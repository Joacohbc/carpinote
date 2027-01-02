// Markdown to blocks, with the cases that `carpinote-core` checks too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { initCore } from "@/core.ts";
import { serializeDocJson } from "@/document/docJson.ts";
import { parseMarkdownToBlocks } from "@/document/markdown.ts";

const repo = join(import.meta.dirname, "../../../..");
const cases = JSON.parse(readFileSync(join(repo, "crates/carpinote-core/tests/fixtures/markdown.json"), "utf8"));
beforeAll(async () => { await initCore(readFileSync(join(repo, "packages/core-wasm/pkg/carpinote_core_wasm_bg.wasm"))); });

/** Lookup of a stored note: each file by its path and by its name. */
function lookupOf(chips = []) {
  return new Map(chips.flatMap((chip) => {
    const meta = { ...chip, stagedName: chip.archivePath };
    return [chip.archivePath, chip.archivePath.split("/").pop(), chip.assetName].map((name) => [name, meta]);
  }));
}

const withoutIds = (json) => JSON.parse(json, (key, value) => (key === "id" ? undefined : value));

describe("Markdown to blocks", () => {
  it.each(cases.map((one) => [one.name, one]))("%s", (_, { markdown, chips, doc }) => {
    const blocks = parseMarkdownToBlocks(markdown.join("\n"), lookupOf(chips));
    expect(withoutIds(serializeDocJson({ title: "Note", blocks }))).toEqual(doc);
  });
});
