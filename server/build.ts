// Bundles server.ts into dist/server.cjs for Vercel (api/index.ts loads it).
//
// Dependencies stay external (loaded from node_modules at runtime), except
// firebase-admin: v14 pulls in ESM-only packages (jose, @google-cloud/storage),
// and Vercel's Node loader can't require() ESM, so the function crashes on start
// with ERR_REQUIRE_ESM. Bundling firebase-admin's tree converts those to CommonJS.
import { build } from "esbuild";
import fs from "fs";

const BUNDLED = new Set(["firebase-admin"]);
const pkg = JSON.parse(fs.readFileSync("package.json", "utf-8"));
const external = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(name => !BUNDLED.has(name));

await build({
  entryPoints: ["server.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  sourcemap: true,
  outfile: "dist/server.cjs",
  external,
  logOverride: { "empty-import-meta": "silent" },
  logLevel: "info",
});
