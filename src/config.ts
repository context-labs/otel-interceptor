import { resolve } from "node:path";

type Config = {
  httpPort: number;
  grpcPort: number;
  httpHost: string;
  grpcHost: string;
  dataDir: string;
  logRequests: boolean;
};

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`${name} must be an integer, got: ${raw}`);
  return n;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

export const config: Config = {
  httpPort: envInt("OTEL_INTERCEPTOR_HTTP_PORT", 4318),
  grpcPort: envInt("OTEL_INTERCEPTOR_GRPC_PORT", 4317),
  httpHost: process.env.OTEL_INTERCEPTOR_HTTP_HOST ?? "0.0.0.0",
  grpcHost: process.env.OTEL_INTERCEPTOR_GRPC_HOST ?? "0.0.0.0",
  dataDir: resolve(process.env.OTEL_INTERCEPTOR_DATA_DIR ?? "./data"),
  logRequests: envBool("OTEL_INTERCEPTOR_LOG_REQUESTS", true),
};
