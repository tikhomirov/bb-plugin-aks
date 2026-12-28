// Refresh from an explicitly selected, tested AKS checkout; never run at activation.
// The bundled core is read strictly from a single Git commit and the generator
// refuses a dirty checkout in bundle paths, so a bundle can never mix working
// tree edits or untracked files with a recorded source SHA.
//
// Bundle entry format: text files are stored as JSON strings; binary files are
// stored as { encoding: "base64", data: "<base64 of exact bytes>" }. The digest
// is computed over the canonical entry strings (text content, or the base64
// data for binary entries), so materialization can reconstruct exact bytes.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { resolve, relative, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw Error("Usage: node scripts/vendor-core.mjs /path/to/aks");
const files = {};
const BUNDLE_PATHS = ["src", "bin", "skills", "package.json", "LICENSE"];
const git = (args, opts = {}) => execFileSync("git", ["-C", root, ...args], {
  maxBuffer: 64 * 1024 * 1024,
  ...opts,
});
const gitText = (args) => git(args, { encoding: "utf8" });
// Raw bytes for blob content: never decode through utf8 or binary files (fonts,
// images) would be irreversibly corrupted at generation time.
const gitBlob = (blob) => git(["cat-file", "blob", blob]);

// Content-based binary detection: a file is binary when it contains a NUL byte
// or its bytes do not round-trip through utf8 decoding (valid utf8 decodes back
// to the exact same bytes).
function isBinary(buffer) {
  if (buffer.includes(0)) return true;
  return Buffer.from(buffer.toString("utf8"), "utf8").equals(buffer) === false;
}

const head = gitText(["rev-parse", "HEAD"]).trim();
if (!/^[0-9a-f]{40}$/i.test(head)) throw new Error(`Cannot determine AKS source SHA from ${root}`);
const override = (process.env.AKS_SOURCE_SHA ?? "").trim();
if (override && override.toLowerCase() !== head.toLowerCase()) {
  throw new Error(`AKS_SOURCE_SHA ${override} does not match ${root} HEAD ${head}`);
}
const sourceSha = head.toLowerCase();

// Refuse a dirty checkout anywhere in bundle paths (modified, staged, deleted,
// untracked, or ignored files), so the vendored tree is a clean commit snapshot.
const status = gitText([
  "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--", ...BUNDLE_PATHS,
]).trim();
if (status) {
  throw new Error(`AKS source is dirty in bundle paths; commit or clean before vendoring:\n${status}`);
}

// Read every bundled AKS file directly from the Git tree of the recorded SHA.
const listing = gitText(["ls-tree", "-r", "-z", sourceSha, "--", ...BUNDLE_PATHS]);
const entries = listing.split("\0").filter(Boolean).map((line) => {
  const tab = line.indexOf("\t");
  const [mode, type, blob] = line.slice(0, tab).split(" ");
  return { mode, type, blob, path: line.slice(tab + 1) };
}).sort((a, b) => a.path.localeCompare(b.path));
for (const entry of entries) {
  if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
    throw new Error(`Unsupported non-regular file in AKS bundle paths: ${entry.path} (${entry.mode})`);
  }
  const bytes = gitBlob(entry.blob);
  if (isBinary(bytes)) {
    files[entry.path] = { encoding: "base64", data: bytes.toString("base64") };
  } else {
    files[entry.path] = bytes.toString("utf8");
  }
}

const adapter = fileURLToPath(new URL("../host/aks-adapter.mjs", import.meta.url));
files["aks-adapter.mjs"] = await readFile(adapter, "utf8");
// The adapter renders project skill drafts from a plugin prompt template, so
// ship that template with the materialized runtime next to the adapter.
const skillDraftTemplate = fileURLToPath(new URL("../prompts/helpers/skill-draft.md", import.meta.url));
files["prompts/helpers/skill-draft.md"] = await readFile(skillDraftTemplate, "utf8");
// AKS core imports yaml for skill frontmatter; vendor that pure-JS runtime dependency.
async function collectYaml(dir) {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await collectYaml(path);
    else if (entry.isFile() && entry.name.endsWith(".js")) {
      files[`node_modules/yaml/${relative(join(root, "node_modules/yaml"), path).replaceAll("\\", "/")}`] = await readFile(path, "utf8");
    }
  }
}
await collectYaml(join(root, "node_modules/yaml/dist"));
for (const name of ["package.json", "LICENSE"]) {
  files[`node_modules/yaml/${name}`] = await readFile(join(root, "node_modules/yaml", name), "utf8");
}
// Canonical digest: every entry collapses to the base64 of its exact bytes
// (utf8 bytes for text entries, decoded bytes for base64 entries). A text file
// stored as a string and as base64 of the same utf8 bytes hashes identically,
// so the digest pins content, not storage format. This is an intentional
// digest-algorithm change from sha256(JSON.stringify(files)) — the old form
// hashed the raw JSON values and could not compare formats.
const canonical = Object.fromEntries(Object.entries(files).map(([path, entry]) => [
  path,
  (typeof entry === "string" ? Buffer.from(entry, "utf8") : Buffer.from(entry.data, "base64")).toString("base64"),
]));
const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
const apiSource = files["src/aks/api.mjs"];
const apiText = typeof apiSource === "string"
  ? apiSource
  : Buffer.from(apiSource?.data ?? "", "base64").toString("utf8");
const apiMatch = apiText.match(/API_VERSION\s*=\s*(\d+)/);
const source = {
  repo: "tikhomirov/aks",
  sha: sourceSha,
  apiVersion: apiMatch ? Number(apiMatch[1]) : null,
};
const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
const vendorDir = join(pluginRoot, "vendor");
await mkdir(vendorDir, { recursive: true });
await writeFile(join(vendorDir, "aks-core.json"), JSON.stringify({ digest, source, files }));
console.log(`Vendored AKS: ${Object.keys(files).length} files, sha256 ${digest}, source ${source.repo}@${source.sha}`);

const engine = await import(pathToFileURL(join(root, "src/aks/modules/assistants/index.mjs")));
const { defaultRole, defaultWorker, offTools, castes } = engine.defaults;
await writeFile(join(vendorDir, "assistants.json"), JSON.stringify({
  defaultRole, defaultWorker, offTools, castes, roles: engine.assistantDelivery(),
}, null, 2) + "\n");
