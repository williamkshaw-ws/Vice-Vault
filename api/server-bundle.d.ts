// The Vercel entry point imports the esbuild bundle that `npm run build` writes to dist/.
// This declaration lets `tsc --noEmit` pass on a fresh checkout, before that bundle exists.
declare module "*/dist/server.cjs" {
  import type { Express } from "express";
  const app: Express;
  export default app;
}
