import { mkdir } from "node:fs/promises";
import { createWriteStream, type WriteStream } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";

export type Signal = "traces" | "metrics" | "logs";

type Envelope = {
  received_at: string;
  transport: "http/json" | "http/protobuf" | "grpc";
  signal: Signal;
  source: {
    remote_addr?: string;
    user_agent?: string;
  };
  payload: unknown;
};

const streams: Partial<Record<Signal, WriteStream>> = {};
const counts: Record<Signal, number> = { traces: 0, metrics: 0, logs: 0 };
let ready: Promise<void> | null = null;

async function ensureReady(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await mkdir(config.dataDir, { recursive: true });
      for (const signal of ["traces", "metrics", "logs"] as const) {
        streams[signal] = createWriteStream(join(config.dataDir, `${signal}.ndjson`), {
          flags: "a",
        });
      }
    })();
  }
  await ready;
}

export async function writeEnvelope(env: Envelope): Promise<void> {
  await ensureReady();
  const stream = streams[env.signal];
  if (!stream) throw new Error(`no stream for signal ${env.signal}`);
  const line = JSON.stringify(env) + "\n";
  if (!stream.write(line)) {
    await new Promise<void>((r) => stream.once("drain", r));
  }
  counts[env.signal]++;
}

export function getCounts(): Readonly<Record<Signal, number>> {
  return counts;
}

export async function closeStreams(): Promise<void> {
  for (const signal of Object.keys(streams) as Signal[]) {
    const s = streams[signal];
    if (s) await new Promise<void>((r) => s.end(r));
  }
}
