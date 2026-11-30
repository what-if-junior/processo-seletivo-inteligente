import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "src/**/*.test.ts"],
  },
  resolve: {
    alias: {
      // `@repo/types` resolves through node_modules to package.json's
      // `types`/`main` -> dist/index.{d.ts,js}, which only exist after a build.
      // tsc copes because it falls back to the package's source `index.ts`
      // (confirmed with --traceResolution); vite has no such fallback and fails
      // with "Failed to resolve entry for package". Point vitest at the same
      // source file so tests do not depend on a prior `npm run build`.
      "@repo/types": path.resolve(__dirname, "../../packages/types/index.ts"),
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
