import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract } from "./contract";
import { runKnowledge } from "./lib/runtime";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async prepare(input, context) {
      const status = await runKnowledge(
        {
          runtimeDir: join(context.experimental_paths.dataDir, "runtime"),
          home: input.home,
          signal: context.signal,
        },
        { operation: "status" },
      ) as { apiVersion?: unknown };
      if (typeof status?.apiVersion !== "number") {
        throw new Error("AKS runtime did not report an API version");
      }
      return { apiVersion: status.apiVersion, nodeVersion: process.version };
    },
    async knowledge(input, context) {
      const result = await runKnowledge(
        {
          runtimeDir: join(context.experimental_paths.dataDir, "runtime"),
          home: input.home,
          signal: context.signal,
          ...(input.request.operation === "tracker_sync_worker" ? { timeoutMs: 600_000 } : {}),
        },
        input.request,
      );
      return { result };
    },
  },
});
