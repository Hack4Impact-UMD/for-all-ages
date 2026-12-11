import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Packages that only the Cloud Functions install. When functions/node_modules
// exists, functions/src imports them from there, while vi.mock("firebase-admin")
// in a test resolves from the repo root, so the mock missed and the real SDK
// loaded. Pointing both at the same copy keeps the mocks applied either way.
const functionsOnly = [
  "firebase-admin",
  "firebase-functions",
  "busboy",
  "@pinecone-database/pinecone",
];
const functionsModules = fileURLToPath(new URL("./functions/node_modules/", import.meta.url));
const alias = functionsOnly
  .filter((name) => existsSync(functionsModules + name))
  .map((name) => ({
    find: new RegExp(`^${name.replace(/[/.]/g, "\\$&")}(?=$|/)`),
    replacement: functionsModules + name,
  }));

// Test-only config; kept separate from vite.config.ts so the app build is untouched.
export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    css: { modules: { classNameStrategy: "non-scoped" } },
  },
});
