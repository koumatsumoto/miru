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
