import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { HunspellDictionary } from "./rules/spelling.ts";

/** Loads the bundled Hunspell en_US dictionary from disk (Node hosts and tests). Browsers fetch the same files. */
export async function loadEnglishDictionary(): Promise<HunspellDictionary> {
  const dir = dirname(createRequire(import.meta.url).resolve("dictionary-en"));
  const [aff, dic] = await Promise.all([readFile(join(dir, "index.aff"), "utf8"), readFile(join(dir, "index.dic"), "utf8")]);
  return { aff, dic };
}
