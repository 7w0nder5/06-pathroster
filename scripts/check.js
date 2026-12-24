import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/cli.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requiredFiles = [
  ".gitattributes",
  ".github/workflows/test.yml",
  ".gitignore",
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "README.zh-CN.md",
  "SECURITY.md",
  "package-lock.json",
  "package.json",
  "scripts/package-smoke.js",
  "src/cli.js",
  "src/core.js",
  "src/errors.js",
  "src/json.js",
  "src/manifest.js",
  "src/output.js",
  "src/paths.js",
  "src/scan.js",
];

for (const file of requiredFiles) {
  const stats = await fs.stat(path.join(root, file));
  assert.equal(stats.isFile(), true, `${file} must be a file`);
}

const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const packageLock = JSON.parse(await fs.readFile(path.join(root, "package-lock.json"), "utf8"));
assert.equal(packageJson.name, "pathroster");
assert.equal(packageJson.version, "0.1.0");
assert.equal(packageJson.version, VERSION);
assert.equal(packageJson.private, true);
assert.equal(packageJson.license, "MIT");
assert.equal(packageJson.type, "module");
assert.deepEqual(packageJson.bin, { pathroster: "src/cli.js" });
assert.deepEqual(packageJson.engines, { node: ">=20" });
assert.deepEqual(packageJson.files, ["src", "LICENSE", "README.md"]);
assert.equal(packageLock.name, packageJson.name);
assert.equal(packageLock.version, packageJson.version);
assert.equal(packageLock.lockfileVersion, 3);
assert.deepEqual(packageLock.packages[""].bin, packageJson.bin);

const cli = await fs.readFile(path.join(root, "src/cli.js"), "utf8");
assert.equal(cli.startsWith("#!/usr/bin/env node\n"), true, "CLI must start with a Node shebang");

const workflow = await fs.readFile(path.join(root, ".github/workflows/test.yml"), "utf8");
assert.match(workflow, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
assert.match(workflow, /actions\/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1/);
assert.match(workflow, /os: \[ubuntu-latest, windows-latest, macos-26-intel\]/);
assert.match(workflow, /node: \[20, 24\]/);

for (const name of ["README.md", "README.zh-CN.md"]) {
  const readme = await fs.readFile(path.join(root, name), "utf8");
  assert.match(readme, /pathroster create <root> --output <manifest\.json>/);
  assert.match(readme, /pathroster verify <root> --manifest <manifest\.json>/);
}

console.log(`Release checks passed for ${packageJson.name} ${packageJson.version}.`);
