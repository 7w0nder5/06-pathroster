import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

test("demo proves a same-size artifact edit is detected by its digest", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const result = spawnSync(process.execPath, [path.join(root, "scripts/demo.js")], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    createExit: 0,
    unchangedExit: 0,
    editedExit: 1,
    sameSizeEdit: "artifact.txt",
    result: { missing: [], unexpected: [], modified: ["artifact.txt"] }
  });
});
