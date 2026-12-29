// Writes the licenses of the Rust crates that ship in the web app and in the desktop app.
// Needs cargo-about 0.9.3 and the crates already downloaded; it never uses the network, because
// the online license sources change with time.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fingerprint, PLACEHOLDER, repoRoot } from "./inputs.mjs";

const VERSION = "0.9.3";
const APPS = { web: "crates/carpinote-wasm", desktop: "apps/desktop/src-tauri" };

const byText = (left, right) => (left < right ? -1 : Number(left > right));

function cargoAbout(...args) {
  return execFileSync("cargo", ["about", ...args], { cwd: repoRoot, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] });
}

/** License files of a crate, without the Apache one: it is a full text that cargo-about recognizes. */
function ownText(manifestPath) {
  const dir = dirname(manifestPath);
  return readdirSync(dir)
    .filter((file) => /^licen[cs]e/i.test(file) && !file.endsWith(".spdx"))
    .sort(byText)
    .map((file) => readFileSync(join(dir, file), "utf8").replaceAll("\r\n", "\n").trim())
    .filter((text) => !text.startsWith("Apache License"))
    .join("\n\n");
}

/**
 * cargo-about gives a blank template when it does not recognize the file of a crate or there is none.
 * A crate without a file keeps an empty text, which the build takes from `content.json` or refuses.
 */
function realTexts({ id, text, used_by }) {
  if (!PLACEHOLDER.test(text)) return [{ id, text, used_by }];
  return used_by.map((use) => ({ id, text: ownText(use.crate.manifest_path), used_by: [use] }));
}

function sameTextTogether(licenses) {
  const groups = new Map();
  for (const { id, text, used_by } of licenses) {
    const clean = text.replaceAll("\r\n", "\n").trim();
    const key = `${id}\n${clean}`;
    if (!groups.has(key)) groups.set(key, { id, text: clean, used_by: [] });
    groups.get(key).used_by.push(...used_by);
  }
  return [...groups.values()];
}

const installed = cargoAbout("--version").trim();
if (!installed.endsWith(` ${VERSION}`)) throw new Error(`cargo-about ${VERSION} is needed and this is ${installed}`);

for (const [app, crate] of Object.entries(APPS)) {
  const report = JSON.parse(cargoAbout("generate", "--format", "json", "--locked", "--offline", "--fail", "-c", "third-party/about.toml", "-m", `${crate}/Cargo.toml`));
  const licenses = sameTextTogether(report.licenses.flatMap(realTexts)).map(({ id, text, used_by }) => ({
    license: id,
    text,
    packages: used_by
      .map(({ crate: { name, version, repository } }) => ({ name, version, ...(repository ? { source: repository } : {}) }))
      .sort((left, right) => byText(`${left.name} ${left.version}`, `${right.name} ${right.version}`)),
  })).sort((left, right) => byText(left.license, right.license) || byText(left.text, right.text));
  writeFileSync(`${repoRoot}third-party/rust-${app}.json`, `${JSON.stringify({ inputs: fingerprint(), licenses }, null, 1)}\n`);
  console.log(`rust-${app}.json: ${report.crates.length} crates, ${licenses.length} license texts`);
}
