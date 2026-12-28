// Refresh from an explicitly selected, tested AKS checkout; never run at activation.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { resolve, relative, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw Error("Usage: node scripts/vendor-core.mjs /path/to/aks");
const files = {};
async function collect(dir) {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (entry.isFile()) files[relative(root, path).replaceAll("\\", "/")] = await readFile(path, "utf8");
  }
}
await collect(join(root, "src"));
await collect(join(root, "bin"));
await collect(join(root, "skills"));
for (const name of ["package.json", "LICENSE"]) files[name] = await readFile(join(root, name), "utf8");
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
const digest = createHash("sha256").update(JSON.stringify(files)).digest("hex");
// Record the exact AKS commit this bundle was built from so the shipped
// core is reproducible and auditable (`npm run vendor:core <aks>` again
// from that commit must reproduce the same digest).
let sourceSha = process.env.AKS_SOURCE_SHA ?? "";
if (!/^[0-9a-f]{40}$/i.test(sourceSha)) {
  sourceSha = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}
if (!/^[0-9a-f]{40}$/i.test(sourceSha)) {
  throw new Error(`Cannot determine AKS source SHA from ${root}; pass AKS_SOURCE_SHA=<40-hex>`);
}
const apiMatch = String(files["src/aks/api.mjs"] ?? "").match(/API_VERSION\s*=\s*(\d+)/);
const source = {
  repo: "tikhomirov/aks",
  sha: sourceSha.toLowerCase(),
  apiVersion: apiMatch ? Number(apiMatch[1]) : null,
};
await mkdir("vendor", { recursive: true });
await writeFile("vendor/aks-core.json", JSON.stringify({ digest, source, files }));
console.log(`Vendored AKS: ${Object.keys(files).length} files, sha256 ${digest}, source ${source.repo}@${source.sha}`);

const engine = await import(pathToFileURL(join(root, "src/aks/modules/assistants/index.mjs")));
const { defaultRole, defaultWorker, offTools, castes } = engine.defaults;
await writeFile("vendor/assistants.json", JSON.stringify({
  defaultRole, defaultWorker, offTools, castes, roles: engine.assistantDelivery(),
}, null, 2) + "\n");
