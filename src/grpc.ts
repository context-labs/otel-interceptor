import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { writeEnvelope, type Signal } from "./writer.ts";
import { config } from "./config.ts";

const here = dirname(fileURLToPath(import.meta.url));
const protoRoot = resolve(here, "proto");

const packageDef = protoLoader.loadSync(
  [
    "opentelemetry/proto/collector/trace/v1/trace_service.proto",
    "opentelemetry/proto/collector/metrics/v1/metrics_service.proto",
    "opentelemetry/proto/collector/logs/v1/logs_service.proto",
  ],
  {
    keepCase: false,
    longs: String,
    enums: String,
    defaults: false,
    oneofs: true,
    arrays: true,
    objects: true,
    bytes: Buffer,
    includeDirs: [protoRoot],
  },
);

const loaded = grpc.loadPackageDefinition(packageDef) as any;

const HEX_FIELD_NAMES = new Set(["traceId", "spanId", "parentSpanId"]);

function normalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (HEX_FIELD_NAMES.has(k) && (Buffer.isBuffer(v) || v instanceof Uint8Array)) {
        out[k] = Buffer.from(v as Uint8Array).toString("hex");
      } else {
        out[k] = normalize(v);
      }
    }
    return out;
  }
  return value;
}

function makeHandler(signal: Signal) {
  return function handler(call: grpc.ServerUnaryCall<any, any>, cb: grpc.sendUnaryData<any>) {
    const ua = (call.metadata.get("user-agent")[0] as string | undefined) ?? undefined;
    const peer = call.getPeer();
    const payload = normalize(call.request);
    writeEnvelope({
      received_at: new Date().toISOString(),
      transport: "grpc",
      signal,
      source: { remote_addr: peer, user_agent: ua },
      payload,
    })
      .then(() => {
        if (config.logRequests) {
          console.log(`[grpc] ${signal} from ${peer} ${ua ?? "?"}`);
        }
        cb(null, {});
      })
      .catch((err) => cb(err));
  };
}

export function createGrpcServer(): grpc.Server {
  const server = new grpc.Server();

  const traceService = loaded.opentelemetry.proto.collector.trace.v1.TraceService;
  const metricsService = loaded.opentelemetry.proto.collector.metrics.v1.MetricsService;
  const logsService = loaded.opentelemetry.proto.collector.logs.v1.LogsService;

  server.addService(traceService.service, { Export: makeHandler("traces") });
  server.addService(metricsService.service, { Export: makeHandler("metrics") });
  server.addService(logsService.service, { Export: makeHandler("logs") });

  return server;
}
