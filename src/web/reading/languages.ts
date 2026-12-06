import { createRegistry } from "@koumatsumoto/miru-highlight";
import * as sourceLanguages from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";

export const languages = createRegistry([...Object.values(sourceLanguages), markdownLanguage]);
