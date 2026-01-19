import { NodeSdk } from "@effect/opentelemetry";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { Layer, Logger, ManagedRuntime } from "effect";
import { OrderService } from "./services/order.ts";

const NodeSdkLive = NodeSdk.layer(() => ({
  resource: { serviceName: "effect-orpc-hono" },
  spanProcessor: new BatchSpanProcessor(
    new OTLPTraceExporter({
      url: "http://localhost:4318/v1/traces",
    }),
  ),
}));

export const AppLive = Layer.mergeAll(Logger.pretty, OrderService.Default).pipe(Layer.provideMerge(NodeSdkLive));

export type AppServices = Layer.Layer.Success<typeof AppLive>;

export const runtime = ManagedRuntime.make(AppLive);
