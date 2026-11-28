import { createRegistry } from "@koumatsumoto/miru-highlight";
import {
  javascript,
  typescript,
  jsx,
  tsx,
  json,
  jsonc,
  python,
  yaml,
} from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";

export const languages = createRegistry([
  javascript,
  typescript,
  jsx,
  tsx,
  json,
  jsonc,
  python,
  yaml,
  markdownLanguage,
]);
