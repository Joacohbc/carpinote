// Fingerprint of what decides the Rust crates of the apps. It is stored with the generated notices,
// so a test finds outdated ones on any system without installing cargo-about.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const INPUTS = [
  "Cargo.lock",
  "Cargo.toml",
  "crates/carpinote-core/Cargo.toml",
  "crates/carpinote-history/Cargo.toml",
  "crates/carpinote-wasm/Cargo.toml",
  "apps/desktop/src-tauri/Cargo.toml",
  "third-party/about.toml",
];

/** Blanks of the license templates. The `[yyyy]` of Apache-2.0 is part of its text. */
export const PLACEHOLDER = /<(?:year|owner|copyright holders?)>/i;

export const repoRoot = fileURLToPath(new URL("../", import.meta.url));

export function fingerprint(read = (path) => readFileSync(`${repoRoot}${path}`, "utf8")) {
  const hash = createHash("sha256");
  for (const path of INPUTS) hash.update(`${path}\n${read(path).replaceAll("\r\n", "\n")}\n`);
  return hash.digest("hex");
}
