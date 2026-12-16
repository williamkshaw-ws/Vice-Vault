import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Kept separate from vite.config.ts so tests don't load the PWA and Tailwind build plugins.
export default defineConfig({
  plugins: [react()],
  test: {
    // Server tests run in Node. Front-end tests opt into a browser-like DOM
    // with a `// @vitest-environment jsdom` comment at the top of the file.
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "server/**/*.test.ts"],
    restoreMocks: true,
    // Password hashing uses 600k PBKDF2 iterations, so a few auth tests are slow by design.
    testTimeout: 20000,
  },
});
