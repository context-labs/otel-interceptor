import * as grpc from "@grpc/grpc-js";
import { createHttpApp } from "./http.ts";
import { createGrpcServer } from "./grpc.ts";
import { config } from "./config.ts";
import { closeStreams, getCounts } from "./writer.ts";

const httpApp = createHttpApp();
const grpcServer = createGrpcServer();

const httpServer = Bun.serve({
  port: config.httpPort,
  hostname: config.httpHost,
  fetch: httpApp.fetch,
});

await new Promise<void>((resolve, reject) => {
  grpcServer.bindAsync(
    `${config.grpcHost}:${config.grpcPort}`,
    grpc.ServerCredentials.createInsecure(),
    (err) => (err ? reject(err) : resolve()),
  );
});

console.log(`otel-interceptor ready`);
console.log(`  http  ${config.httpHost}:${config.httpPort}  (OTLP/HTTP json + protobuf)`);
console.log(`  grpc  ${config.grpcHost}:${config.grpcPort}  (OTLP/gRPC)`);
console.log(`  data  ${config.dataDir}`);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, shutting down...`);
  const counts = getCounts();
  console.log(
    `  received: ${counts.traces} traces, ${counts.metrics} metrics, ${counts.logs} logs`,
  );
  httpServer.stop();
  await new Promise<void>((resolve) => grpcServer.tryShutdown(() => resolve()));
  await closeStreams();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
