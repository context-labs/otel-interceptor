import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import protobuf from "protobufjs";

const here = dirname(fileURLToPath(import.meta.url));
const protoRoot = resolve(here, "proto");

const root = new protobuf.Root();
root.resolvePath = (_origin, target) => {
  if (target.startsWith("/") || target.startsWith(protoRoot)) return target;
  return resolve(protoRoot, target);
};

await root.load(
  [
    "opentelemetry/proto/collector/trace/v1/trace_service.proto",
    "opentelemetry/proto/collector/metrics/v1/metrics_service.proto",
    "opentelemetry/proto/collector/logs/v1/logs_service.proto",
  ],
  { keepCase: false },
);

const Types = {
  traces: {
    request: root.lookupType("opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest"),
    response: root.lookupType("opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse"),
  },
  metrics: {
    request: root.lookupType("opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest"),
    response: root.lookupType(
      "opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceResponse",
    ),
  },
  logs: {
    request: root.lookupType("opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest"),
    response: root.lookupType("opentelemetry.proto.collector.logs.v1.ExportLogsServiceResponse"),
  },
} as const;

export type ProtoSignal = keyof typeof Types;

const HEX_FIELD_NAMES = new Set(["traceId", "spanId", "parentSpanId"]);

function bytesToHex(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString("hex");
}

function postProcess(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (Array.isArray(value)) return value.map(postProcess);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (HEX_FIELD_NAMES.has(k) && (v instanceof Uint8Array || Buffer.isBuffer(v))) {
        out[k] = bytesToHex(v as Uint8Array);
      } else {
        out[k] = postProcess(v);
      }
    }
    return out;
  }
  return value;
}

export function decodeRequest(signal: ProtoSignal, body: Uint8Array): unknown {
  const msg = Types[signal].request.decode(body);
  const obj = Types[signal].request.toObject(msg, {
    longs: String,
    enums: String,
    bytes: Buffer,
    defaults: false,
    arrays: true,
    objects: true,
  });
  return postProcess(obj);
}

export function encodeEmptyResponse(signal: ProtoSignal): Uint8Array {
  const msg = Types[signal].response.create({});
  return Types[signal].response.encode(msg).finish();
}

export { Types as protoTypes };
