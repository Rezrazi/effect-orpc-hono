import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError, os } from "@orpc/server";
import { CORSPlugin } from "@orpc/server/plugins";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { Effect, pipe, Runtime } from "effect";
import { Hono } from "hono";
import { AppLive, type AppServices, runtime } from "./runtime";
import { makeEffectORPC, withFiberContext } from "effect-orpc";
import { requestId } from "hono/request-id";
import { OrderService } from "./services/order.ts";

/**
 * Main HTTP server Effect.
 * Sets up Hono, middleware, routes, and server lifecycle.
 * All requests run as children of this main fiber.
 */
const HttpServer = Effect.gen(function* () {
  // Get the runtime - this will be used by all handlers
  const runtime: Runtime.Runtime<AppServices> = yield* Effect.runtime<AppServices>();

  yield* Effect.logInfo("Initializing HTTP server...");

  // Create Hono app
  const app = new Hono();

  app.use("*", requestId());

  // Helper to run Effect with the runtime
  const runPromise = Runtime.runPromise(runtime);

  yield* Effect.gen(function* () {
    app.use("/*", async (c, next) => {
      const { method, path } = c.req;

      const requestId = c.get("requestId");

      await Effect.gen(function* () {
        yield* Effect.annotateLogsScoped({ requestId });

        yield* Effect.logInfo(`[Request] ${method} ${path}`);

        // Use withFiberContext to pass fiber context (log annotations, spans)
        // to effect-orpc handlers called during next()
        yield* withFiberContext(() => next());

        yield* Effect.logInfo(`[Response] ${method} ${path} (${c.res.status})`);
      }).pipe(Effect.scoped, Effect.withSpan(`${method} ${path}`), runPromise);
    });
  });

  // we pass a runtime directly extracted from the current effect
  const o = makeEffectORPC(runtime, os);

  const router = {
    orders: o.route({ path: "/orders", method: "GET" }).effect(function* () {
      yield* Effect.logInfo("Handler: GET /orders - listing all orders");

      return yield* OrderService.listOrders();
    }),
    test: o.route({ path: "/test", method: "GET" }).effect(function* () {
      return "ok";
    }),
  };

  // Setup OpenAPI handler with error logging
  const openAPIHandler = new OpenAPIHandler(router, {
    plugins: [
      new CORSPlugin(),
      new OpenAPIReferencePlugin({
        schemaConverters: [new ZodToJsonSchemaConverter()],
      }),
    ],
    interceptors: [
      onError(async (error) => {
        await pipe(Effect.logError("ORPC Error", error), runPromise);
      }),
    ],
  });

  // // Logging middleware - runs under the main fiber
  // app.use("/*", async (c, next) => {
  //   const { method, path } = c.req;
  //
  //   const requestId = c.get("requestId");
  //
  //   await Effect.gen(function* () {
  //     yield* Effect.annotateLogsScoped({ method, path, requestId });
  //
  //     yield* Effect.logInfo(`[Request] ${method} ${path}`);
  //   }).pipe(Effect.scoped, runPromise);
  //
  //   await next();
  //
  //   await Effect.gen(function* () {
  //     yield* Effect.logInfo(`[Response] ${method} ${path} (${c.res.status})`);
  //   }).pipe(Effect.scoped, runPromise);
  // });

  // oRPC handler with Effect error logging
  app.use("/*", async (c, next) => {
    const { matched, response } = await openAPIHandler.handle(c.req.raw, {
      prefix: "/api",
    });

    if (matched) {
      return c.newResponse(response.body, response);
    }

    await next();
  });

  // Start server with proper resource management (acquire/release)
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      return Bun.serve({
        fetch: app.fetch,
        port: 3000,
      });
    }),
    (server) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Shutting down server...");

        yield* Effect.promise(async () => server.stop());
      }),
  );

  yield* Effect.logInfo("Server started on http://localhost:3000");

  // Keep the server running
  yield* Effect.never;
});

/**
 * Application entry point.
 * Runs the HTTP server as a scoped Effect with all services provided.
 */

runtime.runPromise(
  pipe(HttpServer, Effect.annotateLogs("service", "backend-service"), Effect.scoped, Effect.provide(AppLive)),
);
