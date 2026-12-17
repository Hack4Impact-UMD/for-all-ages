import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Cloud Functions dependencies are installed only under functions/. Resolve
// them from there so a test's vi.mock("firebase-admin") and the functions
// code's import of it name the same module, and the mock applies.
const functionsRequire = createRequire(new URL("./functions/package.json", import.meta.url));
const functionsDeps = [
  "firebase-admin",
  "firebase-functions/v2/https",
  "firebase-functions/params",
  "busboy",
];

// Test-only config; kept separate from vite.config.ts so the app build is untouched.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: functionsDeps.map((name) => ({
      find: new RegExp(`^${name}$`),
      replacement: functionsRequire.resolve(name),
    })),
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    css: { modules: { classNameStrategy: "non-scoped" } },
  },
});
