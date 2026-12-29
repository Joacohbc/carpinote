// Vite plugin that writes the licenses of everything the app ships: the npm packages that Vite finds in
// the bundle, the Rust crates of `third-party/rust-*.json` and the copied content of `third-party/content.json`.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";
const PACKAGES_FILE = "third-party-packages.json";
const RULE = "=".repeat(80);

const thirdParty = fileURLToPath(new URL("../../../third-party/", import.meta.url));
const readText = (path) => readFileSync(`${thirdParty}${path}`, "utf8");

const PACKAGE_ROOT = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//;
const NOTICE_NAME = /^(?:notice|third[-_ ]?party)/i;

const byText = (left, right) => (left < right ? -1 : Number(left > right));
const label = ({ name, version, license, source }) => `${[name, version].filter(Boolean).join(" ")} (${license})${source ? ` - ${source}` : ""}`;

/** Text of `content.json` for a name; a key that ends in "/" or "-" covers all the names that start with it. */
function knownText(texts, name, read) {
  const key = Object.keys(texts).find((known) => name === known || (/[/-]$/.test(known) && name.startsWith(known)));
  return key ? read(`texts/${texts[key]}`) : "";
}

/** Packages of the bundle with their license text; what a package does not declare comes from `content.json`. */
export function packageEntries(packages, { licenses = {}, texts = {}, sources = {} }, read = readText) {
  return packages.map(({ name, version, identifier = licenses[name], text }) => {
    const found = text || knownText(texts, name, read);
    if (!found.trim() || !identifier) {
      throw new Error(`thirdPartyNotices: ${name} ${version} has no license ${identifier ? "text" : "name"}; add it to third-party/content.json`);
    }
    const source = sources[name];
    // The MPL asks to say where the source is.
    if (identifier === "MPL-2.0" && !source) throw new Error(`thirdPartyNotices: ${name} ${version} needs its source address in third-party/content.json`);
    return { name, version, license: identifier, text: found, source };
  });
}

/** Notices that a package adds to its license, about code that it copied from others. */
export function noticeEntries(moduleIds) {
  const roots = new Map(moduleIds.map((id) => PACKAGE_ROOT.exec(id.replaceAll("\\", "/"))).filter(Boolean).map(([, root, name]) => [root, name]));
  return [...roots].flatMap(([root, name]) => readdirSync(root)
    .filter((file) => NOTICE_NAME.test(file))
    .map((file) => ({ name, license: file, text: readFileSync(`${root}/${file}`, "utf8") })));
}

/** Crates of a list; those that do not carry their text take it from `content.json`. */
export function rustEntries({ licenses }, texts = {}, read = readText) {
  return licenses.flatMap(({ license, text, packages }) => packages.map((entry) => {
    const found = text || knownText(texts, entry.name, read);
    if (!found.trim()) throw new Error(`thirdPartyNotices: the crate ${entry.name} ${entry.version} has no license text; add it to third-party/content.json`);
    return { ...entry, license, text: found };
  }));
}

/** One section per different text, with everything that is under it. */
export function formatNotices(ownLicense, entries) {
  const sections = new Map();
  for (const entry of entries) {
    const text = entry.text.replaceAll("\r\n", "\n").trim();
    if (!sections.has(text)) sections.set(text, new Set());
    sections.get(text).add(label(entry));
  }
  const body = [...sections]
    .map(([text, labels]) => `${[...labels].sort(byText).join("\n")}\n\n${text}`)
    .sort(byText);
  return `${[`carpinote\n\n${ownLicense.trim()}\n\ncarpinote includes the following third-party software and content.`, ...body].join(`\n\n${RULE}\n\n`)}\n`;
}

/** `rust` names the crate lists that the app carries: "web" is the WASM core and "desktop" the native program. */
export function thirdPartyNotices({ rust }) {
  return {
    name: "carpinote-third-party-notices",
    config: () => ({ build: { license: { fileName: PACKAGES_FILE } } }),
    configureServer(server) {
      // Without this, the development server answers with the page of the app.
      server.middlewares.use(`/${NOTICES_FILE}`, (_request, response) => {
        response.statusCode = 404;
        response.end();
      });
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const packages = bundle[PACKAGES_FILE];
        if (!packages) throw new Error("thirdPartyNotices: Vite did not list the packages of the bundle");
        delete bundle[PACKAGES_FILE];
        const { packages: known, crates, content } = JSON.parse(readText("content.json"));
        const entries = [
          ...packageEntries(JSON.parse(String(packages.source)), known),
          ...noticeEntries(Object.values(bundle).flatMap((file) => (file.type === "chunk" ? file.moduleIds : []))),
          ...rust.flatMap((app) => rustEntries(JSON.parse(readText(`rust-${app}.json`)), crates)),
          ...content.filter(({ app }) => !app || rust.includes(app)).map((entry) => ({ ...entry, text: readText(`texts/${entry.text}`) })),
        ];
        this.emitFile({ type: "asset", fileName: NOTICES_FILE, source: formatNotices(readText("../LICENSE"), entries) });
      },
    },
  };
}
