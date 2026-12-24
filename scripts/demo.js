import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const cli = path.join(root, "src/cli.js");
const temporary = await mkdtemp(path.join(os.tmpdir(), "pathroster-demo-"));
const tree = path.join(temporary, "release");
const manifest = path.join(temporary, "release.pathroster.json");

function run(arguments_) {
  return spawnSync(process.execPath, [cli, ...arguments_], { cwd: root, encoding: "utf8" });
}

try {
  await mkdir(tree);
  await writeFile(path.join(tree, "artifact.txt"), "release-A\n");
  const create = run(["create", tree, "--output", manifest]);
  assert.equal(create.status, 0, create.stderr);
  assert.deepEqual(JSON.parse(create.stdout), { fileCount: 1 });

  const unchanged = run(["verify", tree, "--manifest", manifest]);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.deepEqual(JSON.parse(unchanged.stdout), { missing: [], unexpected: [], modified: [] });

  await writeFile(path.join(tree, "artifact.txt"), "release-B\n");
  const edited = run(["verify", tree, "--manifest", manifest]);
  assert.equal(edited.status, 1, edited.stderr);
  assert.deepEqual(JSON.parse(edited.stdout), { missing: [], unexpected: [], modified: ["artifact.txt"] });

  process.stdout.write(`${JSON.stringify({
    createExit: create.status,
    unchangedExit: unchanged.status,
    editedExit: edited.status,
    sameSizeEdit: "artifact.txt",
    result: JSON.parse(edited.stdout)
  })}\n`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
