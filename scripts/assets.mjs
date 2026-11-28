import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
const assets = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist", "web", "assets");
await mkdir(assets, { recursive: true });
await cp(
  "node_modules/@mermaid-js/tiny/dist/mermaid.tiny.js",
  path.join(assets, "mermaid.tiny.js"),
);
