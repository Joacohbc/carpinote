// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fingerprint, PLACEHOLDER } from "../../../third-party/inputs.mjs";
import { formatNotices, noticeEntries, packageEntries, rustEntries } from "./notices.js";

const MIT = "MIT License\n\nCopyright (c) Someone";

describe("third-party notices", () => {
  it("groups what shares a license text and keeps apart what does not", () => {
    const notices = formatNotices("Own license", [
      { name: "b", version: "2.0.0", license: "MIT", text: `${MIT}\n` },
      { name: "a", version: "1.0.0", license: "MIT", text: MIT.replaceAll("\n", "\r\n") },
      { name: "a", version: "1.0.0", license: "MIT", text: MIT },
      { name: "font", license: "OFL-1.1", text: "Open Font License", source: "https://example.com" },
    ]);
    expect(notices).toContain("Own license");
    expect(notices).toContain(`a 1.0.0 (MIT)\nb 2.0.0 (MIT)\n\n${MIT}`);
    expect(notices).toContain("font (OFL-1.1) - https://example.com\n\nOpen Font License");
    expect(notices.split("Copyright (c) Someone")).toHaveLength(2);
  });

  it("takes the text that a package does not carry from the repository", () => {
    const read = (path) => `text of ${path}`;
    const texts = { "@scope/": "scope.txt", exact: "exact.txt" };
    const entries = packageEntries([
      { name: "@scope/one", version: "1.0.0", identifier: "MIT" },
      { name: "exact", version: "1.0.0", identifier: "MIT" },
      { name: "own", version: "1.0.0", identifier: "ISC", text: "its text" },
      { name: "old", version: "1.0.0", text: "old text" },
    ], { licenses: { old: "MIT" }, texts }, read);
    expect(entries.map(({ text }) => text)).toEqual(["text of texts/scope.txt", "text of texts/exact.txt", "its text", "old text"]);
    expect(entries.at(-1).license).toBe("MIT");
  });

  it("says where the source of an MPL package is, or stops the build", () => {
    const packages = [{ name: "files", version: "1.0.0", identifier: "MPL-2.0", text: "MPL" }];
    expect(packageEntries(packages, { sources: { files: "https://example.com/files" } })[0].source).toBe("https://example.com/files");
    expect(() => packageEntries(packages, {})).toThrow("files 1.0.0");
  });

  it("adds the notices that a package has besides its license", () => {
    const dir = mkdtempSync(join(tmpdir(), "notices-"));
    try {
      const root = join(dir, "node_modules/@scope/one");
      mkdirSync(join(root, "dist"), { recursive: true });
      writeFileSync(join(root, "LICENSE"), "license");
      writeFileSync(join(root, "THIRD_PARTY_NOTICES"), "copied code");
      const entries = noticeEntries([join(root, "dist/a.js"), join(root, "dist/b.js"), "\0virtual", "/app/src/main.ts"]);
      expect(entries).toEqual([{ name: "@scope/one", license: "THIRD_PARTY_NOTICES", text: "copied code" }]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("refuses a package without a license or without its text", () => {
    expect(() => packageEntries([{ name: "exactly", version: "1.0.0", identifier: "MIT" }], { texts: { exact: "exact.txt" } })).toThrow("exactly 1.0.0 has no license text");
    expect(() => packageEntries([{ name: "odd", version: "1.0.0", text: "something" }], {})).toThrow("odd 1.0.0 has no license name");
  });

  it("takes the text of a crate without a file from the repository and refuses one without any", () => {
    const list = { licenses: [{ license: "MIT", text: "", packages: [{ name: "objc2-io", version: "1.0.0" }] }] };
    expect(rustEntries(list, { "objc2-": "objc2.txt" }, (path) => path)[0].text).toBe("texts/objc2.txt");
    expect(() => rustEntries(list, { objc2: "objc2.txt" })).toThrow("objc2-io 1.0.0 has no license text");
  });

  it("has the Rust licenses of the current crates; run `pnpm notices` when this fails", () => {
    for (const app of ["web", "desktop"]) {
      const { inputs, licenses } = JSON.parse(readFileSync(new URL(`../../../third-party/rust-${app}.json`, import.meta.url), "utf8"));
      expect(inputs, `rust-${app}.json`).toBe(fingerprint());
      expect(licenses.filter(({ text }) => PLACEHOLDER.test(text)).flatMap(({ packages }) => packages)).toEqual([]);
    }
  });
});
