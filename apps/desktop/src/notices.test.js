// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("the interface build ships the licenses of the native program", () => {
  const notices = readFileSync(resolve(import.meta.dirname, "../dist/THIRD_PARTY_NOTICES.txt"), "utf8");
  for (const name of ["tauri 2", "wry 0", "gix-pack 0", "zip 2", "objc2 0", "windows 0", "react 19", "WebView2 loader", "Rust standard library", "Excalifont"]) {
    expect(notices, name).toMatch(new RegExp(`^${name}`, "m"));
  }
  for (const holder of ["Mads Marquart", "Tauri Apps Contributors", "Dropbox, Inc.", "Rich Felker"]) expect(notices).toContain(holder);
  expect(notices).toMatch(/^brotli-decompressor \S+ \(BSD-3-Clause\)/m);
  expect(notices).not.toMatch(/<(?:year|owner|copyright holders?)>/i);
});
