import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  HELP_TEXT,
  VERSION,
  parseArguments,
  run,
} from "../src/cli.js";
import {
  assertCliError,
  cliPath,
  runCli,
  temporaryDirectory,
} from "./helpers.js";

test("argument parsing accepts only the four documented command shapes", () => {
  assert.deepEqual(parseArguments(["--help"]), { command: "help" });
  assert.deepEqual(parseArguments(["--version"]), { command: "version" });
  assert.deepEqual(
    parseArguments(["create", "root", "--output", "manifest.json"]),
    { command: "create", root: "root", output: "manifest.json" },
  );
  assert.deepEqual(
    parseArguments(["verify", "root", "--manifest", "manifest.json"]),
    { command: "verify", root: "root", manifest: "manifest.json" },
  );

  for (const argv of [
    [],
    ["help"],
    ["create", "root", "manifest.json"],
    ["create", "root", "--manifest", "manifest.json"],
    ["verify", "root", "--output", "manifest.json"],
    ["--help", "extra"],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error) => error.code === "INVALID_INVOCATION"
        && error.message === "invalid invocation; run pathroster --help",
    );
  }
});

test("help, version, and invocation errors honor the stream contract", async () => {
  assert.deepEqual(await runCli(["--help"]), {
    code: 0,
    stdout: HELP_TEXT,
    stderr: "",
  });
  assert.deepEqual(await runCli(["--version"]), {
    code: 0,
    stdout: `${VERSION}\n`,
    stderr: "",
  });
  assertCliError(
    await runCli([]),
    "invalid invocation; run pathroster --help",
  );
});

test("create and verify return fixed compact JSON with fixed field order", async (t) => {
  const workspace = await temporaryDirectory(t, "pathroster cli 空格-");
  const root = join(workspace, "tree 目录");
  const output = join(workspace, "tree 清单.json");
  await mkdir(root);
  await writeFile(join(root, "a.txt"), "alpha", "utf8");

  assert.deepEqual(await runCli(["create", root, "--output", output]), {
    code: 0,
    stdout: '{"fileCount":1}\n',
    stderr: "",
  });
  assert.deepEqual(await runCli(["verify", root, "--manifest", output]), {
    code: 0,
    stdout: '{"missing":[],"unexpected":[],"modified":[]}\n',
    stderr: "",
  });

  await writeFile(join(root, "a.txt"), "changed", "utf8");
  await writeFile(join(root, "new.txt"), "new", "utf8");
  assert.deepEqual(await runCli(["verify", root, "--manifest", output]), {
    code: 1,
    stdout: '{"missing":[],"unexpected":["new.txt"],"modified":["a.txt"]}\n',
    stderr: "",
  });
});

test("unexpected failures still use exit 2 and never leak an exception message", async () => {
  let stderr = "";
  const code = await run(["--help"], {
    stdout: { write: () => { throw new Error("sensitive detail"); } },
    stderr: { write: (value) => { stderr += value; } },
  });
  assert.equal(code, 2);
  assert.equal(stderr, "pathroster: unexpected failure\n");
  assert.equal(stderr.includes("sensitive detail"), false);
});

test("the executable entrypoint propagates exit codes and exact streams", () => {
  const help = spawnSync(process.execPath, [cliPath, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.equal(help.stdout, HELP_TEXT);
  assert.equal(help.stderr, "");

  const invalid = spawnSync(process.execPath, [cliPath], { encoding: "utf8" });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(
    invalid.stderr,
    "pathroster: invalid invocation; run pathroster --help\n",
  );
});
