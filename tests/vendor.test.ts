import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, afterEach } from "vitest";
import coreBundle from "../vendor/aks-core.json";
import assistants from "../vendor/assistants.json";
import {
  bundleEntryBytes,
  verifyCoreBundle,
  type CoreBundleBinaryEntry,
  type CoreBundleShape,
} from "../lib/runtime";

const bundle = coreBundle as unknown as CoreBundleShape;

// The vendored blob comparison needs an AKS git checkout containing the exact
// recorded source commit. CI checks it out into .ci-aks-core next to the
// plugin; local checkouts usually have a sibling ../aks repository.
function sourceRepoFor(sha: string): string | null {
  const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const candidates = [
    process.env.AKS_CORE_REPO,
    join(pluginRoot, ".ci-aks-core"),
    resolve(pluginRoot, "..", "aks"),
    "/home/alex/Projects/aks",
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const probe = spawnSync("git", ["-C", candidate, "cat-file", "-e", `${sha}^{commit}`]);
    if (probe.status === 0) return candidate;
  }
  return null;
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("vendored AKS core bundle", () => {
  it("matches its canonical digest, records a source commit and uses only bundle paths", () => {
    const files = verifyCoreBundle(bundle);
    expect(files).toBe(bundle.files);
    // Independent reimplementation of the canonical digest: every entry
    // collapses to the base64 of its exact bytes, so a text file stored as a
    // string and as base64 of the same utf8 bytes hash identically.
    const canonical = Object.fromEntries(Object.entries(files).map(([file, entry]) => [
      file,
      typeof entry === "string"
        ? Buffer.from(entry, "utf8").toString("base64")
        : Buffer.from(entry.data, "base64").toString("base64"),
    ]));
    const actual = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    expect(actual).toBe(bundle.digest);
    expect(bundle.source?.repo).toBe("tikhomirov/aks");
    expect(bundle.source?.sha).toMatch(/^[0-9a-f]{40}$/);
    for (const path of Object.keys(files)) {
      expect(
        path.startsWith("ui/") || path.startsWith("docs/") || path.startsWith("plugin/"),
        path,
      ).toBe(false);
    }
  });

  it("rejects a tampered bundle, missing source SHA, foreign paths or malformed entries", () => {
    const files = bundle.files!;
    const first = Object.keys(files)[0]!;
    expect(() => verifyCoreBundle({
      ...bundle,
      files: { ...files, [first]: `${String(files[first])}\n// tampered` },
    })).toThrow(/integrity check/);
    expect(() => verifyCoreBundle({ ...bundle, source: { ...bundle.source, sha: "" } }))
      .toThrow(/source commit/);
    expect(() => verifyCoreBundle({
      ...bundle,
      files: { ...files, "ui/src/App.tsx": "export {};" },
    })).toThrow(/unexpected path/);
    expect(() => verifyCoreBundle({
      ...bundle,
      files: { ...files, [first]: { encoding: "utf16" } as unknown as string },
    })).toThrow(/unknown file entry format/);
    // A corrupt base64 entry with a matching digest is still rejected at
    // decode time (verifyCoreBundle canonicalizes, bundleEntryBytes decodes).
    const corrupted = { ...files, [first]: { encoding: "base64", data: "!!!not-base64!!!" } };
    const corruptedCanonical = Object.fromEntries(Object.entries(corrupted).map(([file, entry]) => [
      file,
      typeof entry === "string"
        ? Buffer.from(entry, "utf8").toString("base64")
        : Buffer.from(entry.data, "base64").toString("base64"),
    ]));
    expect(() => {
      const decoded = verifyCoreBundle({
        ...bundle,
        digest: createHash("sha256").update(JSON.stringify(corruptedCanonical)).digest("hex"),
        files: corrupted,
      });
      for (const entry of Object.values(decoded)) bundleEntryBytes(entry);
    }).toThrow(/corrupt base64 entry/);
  });

  it("stores binary ui-dist fonts losslessly as base64 byte-identical to the source commit", async () => {
    // Every binary entry in the bundle must round-trip to the exact bytes of
    // the recorded source commit (regression: utf8 decoding used to corrupt
    // the woff2 fonts at generation time).
    const files = verifyCoreBundle(bundle);
    const sourceRepo = sourceRepoFor(bundle.source!.sha);
    expect(sourceRepo, `no AKS git checkout contains ${bundle.source!.sha}`).not.toBeNull();
    const binaries = Object.entries(files).filter(
      ([, entry]) => typeof entry !== "string",
    ) as Array<[string, CoreBundleBinaryEntry]>;
    expect(binaries.length).toBeGreaterThan(0);
    for (const [path, entry] of binaries) {
      expect(path).toMatch(/^src\//);
      const bytes = bundleEntryBytes(entry);
      expect(bytes.length, path).toBeGreaterThan(0);
      const blob = spawnSync("git", ["-C", sourceRepo!, "cat-file", "blob", `${bundle.source!.sha}:${path}`], {
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(blob.status, path).toBe(0);
      expect(Buffer.from(blob.stdout as Uint8Array).equals(bytes), path).toBe(true);
    }
    // The known font assets must be among the binary entries, with pinned
    // sha256 and exact byte lengths taken from the source commit blobs.
    const expected = {
      "src/aks/ui-dist/assets/manrope-cyrillic-ext-wght-normal-CjXd_BBD.woff2": { sha256: "3c09135e88bbfcd848e99be137710afbb615a8d9a73c5c48e6cb0245a162af1d", bytes: 2588 },
      "src/aks/ui-dist/assets/manrope-cyrillic-wght-normal-DfGDO6bq.woff2": { sha256: "447c49583b1b735cc6f566151db1d24354cec41076c55dd98455cfbde9e806c1", bytes: 14352 },
      "src/aks/ui-dist/assets/manrope-greek-wght-normal-DYTlBpHj.woff2": { sha256: "e507c109c31789b33994646b457ee288639324516357250607c9b1398186e069", bytes: 9268 },
      "src/aks/ui-dist/assets/manrope-latin-ext-wght-normal-C-cYlMBm.woff2": { sha256: "2f7335119075b2079f1d882530bbc18728461612bf90743203d73a74a48f4d9b", bytes: 15160 },
      "src/aks/ui-dist/assets/manrope-latin-wght-normal-B6Sd7_ZV.woff2": { sha256: "8c2def024c1bf31aacf3624ae3c4d701269b4ec3dc765c04830839f0d36b2d9e", bytes: 24532 },
      "src/aks/ui-dist/assets/manrope-vietnamese-wght-normal-CYN2vEce.woff2": { sha256: "dbf64d973b3987844df30992c93f47d24ac8935ee8c9b1e320942aeb1b367703", bytes: 8388 },
    };
    expect(binaries.map(([p]) => p).sort()).toEqual(Object.keys(expected).sort());
    for (const [path, meta] of Object.entries(expected)) {
      const bytes = bundleEntryBytes(files[path] as CoreBundleBinaryEntry);
      expect(bytes.length, path).toBe(meta.bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), path).toBe(meta.sha256);
    }
  });

  it("reconstructs exact binary bytes through a generator-style round trip", async () => {
    // Fixture bytes that break an utf8 round trip (0x80-0xFF, NUL, lone high
    // bytes) — exactly what the generator must survive via base64.
    const raw = Uint8Array.from({ length: 256 }, (_, i) => i);
    const header = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x81, 0xfe, 0xff]);
    const fixtureBytes = Buffer.concat([header, Buffer.from(raw), Buffer.from([0xff])]);
    const stored: CoreBundleBinaryEntry = { encoding: "base64", data: fixtureBytes.toString("base64") };
    const restored = bundleEntryBytes(stored);
    expect(restored.equals(fixtureBytes)).toBe(true);
    expect(createHash("sha256").update(restored).digest("hex"))
      .toBe(createHash("sha256").update(fixtureBytes).digest("hex"));
    expect(restored.length).toBe(fixtureBytes.length);
    // And the same bytes must never be representable as lossless utf8 text.
    expect(Buffer.from(fixtureBytes.toString("latin1"), "utf8").equals(fixtureBytes)).toBe(false);

    // End-to-end: a tiny vendor-like manifest with the fixture as base64
    // materializes through the runtime helpers to identical bytes on disk.
    const root = await mkdtemp(join(tmpdir(), "aks-binary-"));
    dirs.push(root);
    await writeFile(join(root, "asset.bin"), bundleEntryBytes(stored));
    const onDisk = await import("node:fs/promises").then((m) => m.readFile(join(root, "asset.bin")));
    expect(onDisk.equals(fixtureBytes)).toBe(true);
  });

  it("delivers the strategist read-only write contract from the bundled catalog", () => {
    const catalog = JSON.parse(String(bundle.files!["src/aks/modules/assistants/catalog.json"]));
    expect(catalog.roles.strategist.readOnlyCode).toBe(true);
    expect(catalog.roles.strategist.readOnlyMemory).toBe(true);
    expect(catalog.roles.strategist.tools).not.toContain("aks_strategy_file");
    expect(assistants.roles.strategist.readOnlyCode).toBe(true);
    expect(assistants.roles.strategist.tools).not.toContain("aks_strategy_file");
    expect(assistants.roles.strategist.mode).toContain("aks:strategy-proposal:v1:start");
  });
});
