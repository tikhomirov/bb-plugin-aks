import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      // Project code only: generic shadcn primitives in components/ui and the
      // child-process host adapter are not V8-instrumented by these tests.
      include: ["server.ts", "app.tsx", "components/navigation.tsx", "components/modules.tsx", "contract.ts", "host.ts", "lib/**/*.ts"],
      reporter: ["text-summary"],
      thresholds: { statements: 80, lines: 80 },
    },
  },
});
