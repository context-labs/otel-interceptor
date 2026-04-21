import { createReadStream, watch as fsWatch, statSync, existsSync } from "node:fs";
import { writeFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";

type Attribute = { key: string; value?: Record<string, unknown> };

type Span = {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  kind?: string;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes?: Attribute[];
  events?: unknown[];
  links?: unknown[];
  status?: unknown;
  resource?: { attributes?: Attribute[] };
  scope?: { name?: string; version?: string; attributes?: Attribute[] };
};

type LogRecord = {
  traceId?: string;
  spanId?: string;
  timeUnixNano?: string;
  observedTimeUnixNano?: string;
  severityText?: string;
  severityNumber?: string | number;
  body?: unknown;
  attributes?: Attribute[];
  resource?: { attributes?: Attribute[] };
  scope?: { name?: string; version?: string; attributes?: Attribute[] };
};

type TraceBundle = {
  traceId: string;
  spanCount: number;
  logCount: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  durationMs: number;
  services: string[];
  spans: Span[];
  logs?: LogRecord[];
};

function stringValue(attr: Attribute | undefined): string | undefined {
  const v = attr?.value as Record<string, unknown> | undefined;
  if (!v) return undefined;
  return typeof v.stringValue === "string" ? v.stringValue : undefined;
}

function serviceName(resource: { attributes?: Attribute[] } | undefined): string | undefined {
  return stringValue(resource?.attributes?.find((a) => a.key === "service.name"));
}

async function readNdjsonLines(path: string): Promise<unknown[]> {
  if (!existsSync(path)) return [];
  const out: unknown[] = [];
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }) });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch (err) {
      console.warn(`[compact] skipping malformed line in ${path}: ${(err as Error).message}`);
    }
  }
  return out;
}

function flattenSpans(envelopes: unknown[]): Span[] {
  const out: Span[] = [];
  for (const env of envelopes) {
    const payload = (env as { payload?: { resourceSpans?: unknown[] } })?.payload;
    for (const rs of payload?.resourceSpans ?? []) {
      const resource = (rs as { resource?: Span["resource"] })?.resource;
      for (const ss of (rs as { scopeSpans?: unknown[] }).scopeSpans ?? []) {
        const scope = (ss as { scope?: Span["scope"] })?.scope;
        for (const sp of (ss as { spans?: Span[] }).spans ?? []) {
          out.push({ ...sp, resource, scope });
        }
      }
    }
  }
  return out;
}

function flattenLogs(envelopes: unknown[]): LogRecord[] {
  const out: LogRecord[] = [];
  for (const env of envelopes) {
    const payload = (env as { payload?: { resourceLogs?: unknown[] } })?.payload;
    for (const rl of payload?.resourceLogs ?? []) {
      const resource = (rl as { resource?: LogRecord["resource"] })?.resource;
      for (const sl of (rl as { scopeLogs?: unknown[] }).scopeLogs ?? []) {
        const scope = (sl as { scope?: LogRecord["scope"] })?.scope;
        for (const lr of (sl as { logRecords?: LogRecord[] }).logRecords ?? []) {
          out.push({ ...lr, resource, scope });
        }
      }
    }
  }
  return out;
}

function bundleTraces(spans: Span[], logs: LogRecord[] | null): TraceBundle[] {
  const byTrace = new Map<string, { spans: Span[]; logs: LogRecord[] }>();
  for (const sp of spans) {
    if (!sp.traceId) continue;
    let b = byTrace.get(sp.traceId);
    if (!b) {
      b = { spans: [], logs: [] };
      byTrace.set(sp.traceId, b);
    }
    b.spans.push(sp);
  }
  if (logs) {
    for (const lr of logs) {
      if (!lr.traceId) continue;
      const b = byTrace.get(lr.traceId);
      if (!b) continue;
      b.logs.push(lr);
    }
  }

  const bundles: TraceBundle[] = [];
  for (const [traceId, { spans: ts, logs: tl }] of byTrace) {
    ts.sort((a, b) => (a.startTimeUnixNano ?? "").localeCompare(b.startTimeUnixNano ?? ""));
    tl.sort((a, b) =>
      (a.timeUnixNano ?? a.observedTimeUnixNano ?? "").localeCompare(
        b.timeUnixNano ?? b.observedTimeUnixNano ?? "",
      ),
    );

    let startNs = BigInt("0xffffffffffffffff");
    let endNs = 0n;
    const services = new Set<string>();
    for (const sp of ts) {
      const svc = serviceName(sp.resource);
      if (svc) services.add(svc);
      if (sp.startTimeUnixNano) {
        const n = BigInt(sp.startTimeUnixNano);
        if (n < startNs) startNs = n;
      }
      if (sp.endTimeUnixNano) {
        const n = BigInt(sp.endTimeUnixNano);
        if (n > endNs) endNs = n;
      }
    }
    const durationMs =
      endNs > startNs ? Number((endNs - startNs) / 1_000_000n) + Number((endNs - startNs) % 1_000_000n) / 1e6 : 0;

    const bundle: TraceBundle = {
      traceId,
      spanCount: ts.length,
      logCount: tl.length,
      startTimeUnixNano: startNs.toString(),
      endTimeUnixNano: endNs.toString(),
      durationMs,
      services: [...services].sort(),
      spans: ts,
    };
    if (logs) bundle.logs = tl;
    bundles.push(bundle);
  }

  bundles.sort((a, b) => a.startTimeUnixNano.localeCompare(b.startTimeUnixNano));
  return bundles;
}

async function writeJsonl(path: string, bundles: TraceBundle[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const body = bundles.map((b) => JSON.stringify(b)).join("\n") + (bundles.length ? "\n" : "");
  await writeFile(path, body, "utf8");
}

type Options = {
  tracesIn: string;
  logsIn: string | null;
  out: string;
  watch: boolean;
};

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    tracesIn: "data/traces.ndjson",
    logsIn: null,
    out: "data/traces-by-trace.jsonl",
    watch: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--in") opts.tracesIn = argv[++i]!;
    else if (a === "--out") opts.out = argv[++i]!;
    else if (a === "--logs") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        opts.logsIn = argv[++i]!;
      } else {
        opts.logsIn = "data/logs.ndjson";
      }
    } else if (a === "--watch") opts.watch = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        [
          "usage: bun run src/compact-traces.ts [options]",
          "",
          "  --in <path>     traces ndjson input   (default: data/traces.ndjson)",
          "  --out <path>    jsonl output          (default: data/traces-by-trace.jsonl)",
          "  --logs [path]   also merge logs with matching traceId (default path: data/logs.ndjson)",
          "  --watch         re-run whenever inputs change",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  opts.tracesIn = resolve(opts.tracesIn);
  if (opts.logsIn) opts.logsIn = resolve(opts.logsIn);
  opts.out = resolve(opts.out);
  return opts;
}

async function runOnce(opts: Options): Promise<{ traces: number; spans: number; logs: number }> {
  const traceEnvs = await readNdjsonLines(opts.tracesIn);
  const spans = flattenSpans(traceEnvs);
  const logs = opts.logsIn ? flattenLogs(await readNdjsonLines(opts.logsIn)) : null;
  const bundles = bundleTraces(spans, logs);
  await writeJsonl(opts.out, bundles);
  return {
    traces: bundles.length,
    spans: spans.length,
    logs: logs?.length ?? 0,
  };
}

function log(opts: Options, r: { traces: number; spans: number; logs: number }): void {
  const bits = [
    `${r.traces} traces`,
    `${r.spans} spans`,
    opts.logsIn ? `${r.logs} logs` : null,
  ]
    .filter(Boolean)
    .join(", ");
  console.log(`[compact] wrote ${bits} -> ${opts.out}`);
}

function watchMode(opts: Options): void {
  console.log(`[compact] watching ${opts.tracesIn}${opts.logsIn ? ` + ${opts.logsIn}` : ""}`);
  let pending = false;
  let running = false;
  async function trigger(): Promise<void> {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      const r = await runOnce(opts);
      log(opts, r);
    } catch (err) {
      console.error(`[compact] error: ${(err as Error).message}`);
    } finally {
      running = false;
      if (pending) {
        pending = false;
        setTimeout(() => void trigger(), 50);
      }
    }
  }

  const watched = new Set<string>();
  function ensureWatched(path: string): void {
    if (watched.has(path)) return;
    const dir = dirname(path);
    try {
      fsWatch(dir, { persistent: true }, (_event, filename) => {
        if (filename && resolve(dir, filename.toString()) === path) {
          void trigger();
        }
      });
      watched.add(path);
    } catch (err) {
      console.warn(`[compact] cannot watch ${dir}: ${(err as Error).message}`);
    }
  }

  ensureWatched(opts.tracesIn);
  if (opts.logsIn) ensureWatched(opts.logsIn);

  // Poll as a fallback so watch works even on volumes where fs.watch is unreliable.
  let lastSizes = new Map<string, number>();
  function sizeOf(path: string): number {
    try {
      return statSync(path).size;
    } catch {
      return -1;
    }
  }
  setInterval(() => {
    for (const p of [opts.tracesIn, opts.logsIn].filter(Boolean) as string[]) {
      const s = sizeOf(p);
      if (s !== lastSizes.get(p)) {
        lastSizes.set(p, s);
        void trigger();
      }
    }
  }, 1000);

  void trigger();
}

const opts = parseArgs(process.argv.slice(2));
if (opts.watch) {
  watchMode(opts);
} else {
  const r = await runOnce(opts);
  log(opts, r);
}
