import { Hono } from "hono";
import type { Context } from "hono";
import { writeEnvelope, type Signal } from "./writer.ts";
import { decodeRequest, encodeEmptyResponse, type ProtoSignal } from "./protobuf.ts";
import { normalizeOtlpJson } from "./json-normalize.ts";
import { config } from "./config.ts";

const signals: Record<string, ProtoSignal> = {
  "/v1/traces": "traces",
  "/v1/metrics": "metrics",
  "/v1/logs": "logs",
};

async function handleExport(c: Context, signal: Signal): Promise<Response> {
  const contentType = (c.req.header("content-type") ?? "").toLowerCase();
  const userAgent = c.req.header("user-agent");
  const remoteAddr =
    c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? undefined;

  if (contentType.includes("application/x-protobuf")) {
    const body = new Uint8Array(await c.req.arrayBuffer());
    const payload = decodeRequest(signal as ProtoSignal, body);
    await writeEnvelope({
      received_at: new Date().toISOString(),
      transport: "http/protobuf",
      signal,
      source: { remote_addr: remoteAddr, user_agent: userAgent },
      payload,
    });
    if (config.logRequests) {
      console.log(`[http/protobuf] ${signal} ${body.byteLength}B from ${userAgent ?? "?"}`);
    }
    const resp = encodeEmptyResponse(signal as ProtoSignal);
    return new Response(resp, {
      status: 200,
      headers: { "content-type": "application/x-protobuf" },
    });
  }

  if (contentType.includes("application/json")) {
    const body = await c.req.json();
    const payload = normalizeOtlpJson(body);
    await writeEnvelope({
      received_at: new Date().toISOString(),
      transport: "http/json",
      signal,
      source: { remote_addr: remoteAddr, user_agent: userAgent },
      payload,
    });
    if (config.logRequests) {
      console.log(`[http/json] ${signal} from ${userAgent ?? "?"}`);
    }
    return c.json({});
  }

  return c.text(`unsupported content-type: ${contentType}`, 415);
}

export function createHttpApp(): Hono {
  const app = new Hono();

  app.get("/", (c) => c.text("otel-interceptor: POST OTLP to /v1/traces, /v1/metrics, /v1/logs"));
  app.get("/healthz", (c) => c.text("ok"));

  for (const [path, signal] of Object.entries(signals)) {
    app.post(path, (c) => handleExport(c, signal));
  }

  app.onError((err, c) => {
    console.error(`[http] error on ${c.req.method} ${c.req.path}:`, err);
    return c.text(`error: ${(err as Error).message}`, 500);
  });

  return app;
}
