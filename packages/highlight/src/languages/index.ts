import { ecmascript } from "./ecmascript.ts";
import { jsonLanguage } from "./json.ts";

export const javascript = ecmascript("javascript", [".js", ".mjs", ".cjs"], ["js", "mjs", "cjs"]);
export const typescript = ecmascript("typescript", [".ts", ".mts", ".cts"], ["ts", "mts", "cts"]);
export const jsx = ecmascript("jsx", [".jsx"], []);
export const tsx = ecmascript("tsx", [".tsx"], []);
export const json = jsonLanguage(false);
export const jsonc = jsonLanguage(true);

export { python } from "./python.ts";
export { yaml } from "./yaml.ts";

export { csharp } from "./csharp.ts";
export { css } from "./css.ts";
export { csv, tsv } from "./delimited.ts";
export { dotenv } from "./dotenv.ts";
export { gitattributes, gitignore } from "./git-patterns.ts";
export { html, xml } from "./markup.ts";
export { shell } from "./shell.ts";
export { sql } from "./sql.ts";
export { toml } from "./toml.ts";
