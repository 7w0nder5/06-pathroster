import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../src/cli.js";

export const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
export const cliPath = join(projectRoot, "src", "cli.js");

export async function temporaryDirectory(t, label = "pathroster-test-") {
  const directory = await mkdtemp(join(tmpdir(), label));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function runCli(args) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    stdout: { write: (value) => { stdout += value; } },
    stderr: { write: (value) => { stderr += value; } },
  });
  return { code, stdout, stderr };
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function assertCliError(result, message) {
  assert.deepEqual(result, {
    code: 2,
    stdout: "",
    stderr: `pathroster: ${message}\n`,
  });
}
