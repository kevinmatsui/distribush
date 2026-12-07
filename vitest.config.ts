import path from "node:path";
import { loadEnvConfig } from "@next/env";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// Load .env / .env.local / .env.test like Next.js does, so DB tests run locally too.
loadEnvConfig(process.cwd());

export default defineConfig({
  plugins: [tsconfigPaths()],
  // tsconfig has jsx: "preserve" (Next compiles JSX); tests render components, so use the automatic runtime.
  esbuild: { jsx: "automatic" },
  resolve: {
    // Tests run server code directly; the "server-only" marker would otherwise throw.
    alias: { "server-only": path.resolve(__dirname, "tests/stubs/server-only.ts") },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "lib/**/*.test.ts"],
    exclude: ["node_modules", "e2e/**"],
    globalSetup: ["tests/global-setup.ts"],
    // next-auth imports "next/server" without an extension; let Vite resolve it instead of Node's ESM loader.
    server: { deps: { inline: ["next-auth"] } },
    // DB tests share one database; run files sequentially to keep them deterministic.
    fileParallelism: false,
  },
});
