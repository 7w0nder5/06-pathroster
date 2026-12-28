import assert from "node:assert/strict";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  compareFiles,
  createManifest,
  verifyManifest,
} from "../src/core.js";
import { compareManifestPaths } from "../src/paths.js";
import { sha256, temporaryDirectory } from "./helpers.js";

async function stableMetadata(target) {
  const value = await stat(target, { bigint: true });
  return {
    mode: value.mode,
    size: value.size,
    mtimeNs: value.mtimeNs,
    ctimeNs: value.ctimeNs,
  };
}

test("comparison classifies and byte-sorts all three result groups", () => {
  const expected = [
    { path: "é-missing", size: 1, sha256: "a" },
    { path: "z-missing", size: 1, sha256: "a" },
    { path: "é-modified", size: 1, sha256: "a" },
    { path: "z-modified", size: 1, sha256: "a" },
    { path: "same", size: 1, sha256: "a" },
  ];
  const actual = [
    { path: "é-modified", size: 2, sha256: "a" },
    { path: "z-modified", size: 1, sha256: "b" },
    { path: "é-unexpected", size: 1, sha256: "a" },
    { path: "z-unexpected", size: 1, sha256: "a" },
    { path: "same", size: 1, sha256: "a" },
  ];
  assert.deepEqual(compareFiles(expected, actual), {
    missing: ["z-missing", "é-missing"],
    unexpected: ["z-unexpected", "é-unexpected"],
    modified: ["z-modified", "é-modified"],
  });
});

test("one-shot iterators and sets retain every discrepancy during the ordered merge", () => {
  const expected = [
    { path: "missing", size: 1, sha256: "a" },
    { path: "changed", size: 1, sha256: "b" },
  ];
  const actual = [
    { path: "new", size: 1, sha256: "c" },
    { path: "changed", size: 1, sha256: "d" },
  ];
  const differences = { missing: ["missing"], unexpected: ["new"], modified: ["changed"] };
  assert.deepEqual(compareFiles(expected.values(), new Set(actual)), differences);
  assert.deepEqual(compareFiles(new Set(expected), actual), differences);
  assert.deepEqual(compareFiles(expected, actual.values()), differences);
  assert.throws(() => compareFiles({}, []), TypeError);
});

test("comparison accepts large frozen inventories without mutating either side", () => {
  const files = Array.from({ length: 10000 }, (_, i) =>
    Object.freeze({ path: "file-" + i, size: i, sha256: "a" }));
  const expected = Object.freeze(files.slice(0, -1));
  const actual = Object.freeze(files.slice(1).reverse());
  assert.deepEqual(compareFiles(expected, actual), {
    missing: ["file-0"],
    unexpected: ["file-9999"],
    modified: [],
  });
});

test("merge handles disjoint tails, empty sides and supplementary paths", () => {
  const rows = (names) => names.map((path) => ({ path, size: 1, sha256: "a" }));
  const a = rows(["a", "a/file", "\ue000", "😀", "😀/x"]);
  const b = rows(["a.txt", "a/file", "\ue001", "😀", "😀/y", "😀/z"]);
  b[3].size++;
  assert.deepEqual(compareFiles(a, b), {
    missing: ["a", "\ue000", "😀/x"],
    unexpected: ["a.txt", "\ue001", "😀/y", "😀/z"],
    modified: ["😀"],
  });
  assert.deepEqual(compareFiles(a, []).missing, a.map((row) => row.path));
  assert.deepEqual(compareFiles([], b).unexpected, b.map((row) => row.path));
});

test("creation is deterministic, preserves names, and excludes only root .git", async (t) => {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "tree");
  const output = join(workspace, "manifest.json");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(join(root, "nested", ".git"), { recursive: true });

  const contents = new Map([
    ["e\u0301.txt", "decomposed"],
    ["nested/.git/kept.txt", "nested git file"],
    ["z.txt", "ascii"],
    ["中.txt", "multibyte"],
  ]);
  await Promise.all([
    ...[...contents].map(([relativePath, content]) => writeFile(
      join(root, ...relativePath.split("/")),
      content,
      "utf8",
    )),
    writeFile(join(root, ".git", "ignored.txt"), "ignored", "utf8"),
  ]);

  assert.deepEqual(await createManifest(root, output), { fileCount: 4 });
  const source = await readFile(output, "utf8");
  assert.equal(source.includes("\r"), false);
  assert.equal(source.endsWith("\n"), true);
  assert.equal(source.endsWith("\n\n"), false);

  const manifest = JSON.parse(source);
  assert.deepEqual(Object.keys(manifest), ["schemaVersion", "hashAlgorithm", "files"]);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.hashAlgorithm, "sha256");
  const expectedPaths = [...contents.keys()].sort(compareManifestPaths);
  assert.deepEqual(manifest.files.map(({ path }) => path), expectedPaths);
  for (const file of manifest.files) {
    assert.deepEqual(Object.keys(file), ["path", "size", "sha256"]);
    const content = contents.get(file.path);
    assert.equal(file.size, Buffer.byteLength(content));
    assert.equal(file.sha256, sha256(content));
  }
  assert.equal(source.includes("ignored.txt"), false);
  assert.equal(source.includes("e\u0301.txt"), true);
  assert.equal(source.includes("中.txt"), true);

  assert.deepEqual(await verifyManifest(root, output), {
    missing: [],
    unexpected: [],
    modified: [],
  });
});

test("verification reports missing, unexpected, and modified files", async (t) => {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "tree");
  const manifest = join(workspace, "manifest.json");
  await mkdir(root);
  await Promise.all([
    writeFile(join(root, "z-missing.txt"), "missing z", "utf8"),
    writeFile(join(root, "中-missing.txt"), "missing e", "utf8"),
    writeFile(join(root, "z-modified.txt"), "old z", "utf8"),
    writeFile(join(root, "中-modified.txt"), "old e", "utf8"),
  ]);
  await createManifest(root, manifest);

  await Promise.all([
    rm(join(root, "z-missing.txt")),
    rm(join(root, "中-missing.txt")),
    writeFile(join(root, "z-modified.txt"), "new z", "utf8"),
    writeFile(join(root, "中-modified.txt"), "new e", "utf8"),
    writeFile(join(root, "z-unexpected.txt"), "new", "utf8"),
    writeFile(join(root, "中-unexpected.txt"), "new", "utf8"),
  ]);

  assert.deepEqual(await verifyManifest(root, manifest), {
    missing: ["z-missing.txt", "中-missing.txt"],
    unexpected: ["z-unexpected.txt", "中-unexpected.txt"],
    modified: ["z-modified.txt", "中-modified.txt"],
  });
});

test("verification is read-only for the tree and manifest", async (t) => {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "tree");
  const file = join(root, "file.txt");
  const manifest = join(workspace, "manifest.json");
  await mkdir(root);
  await writeFile(file, "unchanged", "utf8");
  await createManifest(root, manifest);

  const before = {
    entries: await readdir(root),
    fileBytes: await readFile(file),
    fileMetadata: await stableMetadata(file),
    manifestBytes: await readFile(manifest),
    manifestMetadata: await stableMetadata(manifest),
  };
  assert.deepEqual(await verifyManifest(root, manifest), {
    missing: [],
    unexpected: [],
    modified: [],
  });
  const after = {
    entries: await readdir(root),
    fileBytes: await readFile(file),
    fileMetadata: await stableMetadata(file),
    manifestBytes: await readFile(manifest),
    manifestMetadata: await stableMetadata(manifest),
  };
  assert.deepEqual(after, before);
});
