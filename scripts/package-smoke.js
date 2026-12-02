import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  lstat,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const npmExecPath = process.env.npm_execpath;
assert.equal(typeof npmExecPath, "string", "run this check through npm");

function runNpm(args, cacheDirectory, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [npmExecPath, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_cache: cacheDirectory,
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  assert.equal(
    result.status,
    expectedStatus,
    `npm ${args[0]} exited ${result.status}, expected ${expectedStatus}: ${result.stderr}`,
  );
  return result;
}

const temporaryRoot = await mkdtemp(join(tmpdir(), "pathroster-package-smoke-"));
const cacheDirectory = join(temporaryRoot, "cache");
const installDirectory = join(temporaryRoot, "install with spaces");
const packDirectory = join(temporaryRoot, "pack");
const workDirectory = join(temporaryRoot, "工作 area");

try {
  await Promise.all([
    mkdir(cacheDirectory),
    mkdir(installDirectory),
    mkdir(packDirectory),
    mkdir(workDirectory),
  ]);

  const packed = runNpm([
    "pack",
    "--ignore-scripts",
    "--json",
    "--pack-destination",
    packDirectory,
  ], cacheDirectory);
  const artifacts = JSON.parse(packed.stdout);
  assert.equal(artifacts.length, 1);
  const artifact = artifacts[0];
  assert.equal(artifact.name, "pathroster");
  assert.equal(artifact.version, "0.1.0");
  assert.equal(artifact.filename, "pathroster-0.1.0.tgz");
  assert.equal(artifact.entryCount, 12);
  assert.deepEqual(
    artifact.files.map(({ path }) => path).sort(),
    [
      "LICENSE",
      "README.md",
      "README.zh-CN.md",
      "package.json",
      "src/cli.js",
      "src/core.js",
      "src/errors.js",
      "src/json.js",
      "src/manifest.js",
      "src/output.js",
      "src/paths.js",
      "src/scan.js",
    ],
  );

  const tarball = resolve(packDirectory, artifact.filename);
  assert.equal(dirname(tarball), resolve(packDirectory));
  runNpm([
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--offline",
    "--prefix",
    installDirectory,
    tarball,
  ], cacheDirectory);

  const installedPackageDirectory = join(
    installDirectory,
    "node_modules",
    artifact.name,
  );
  const installedPackage = JSON.parse(await readFile(
    join(installedPackageDirectory, "package.json"),
    "utf8",
  ));
  assert.equal(installedPackage.bin.pathroster, "src/cli.js");
  const installedCli = resolve(
    installedPackageDirectory,
    installedPackage.bin.pathroster,
  );
  assert.equal((await lstat(installedCli)).isFile(), true);
  const launcher = join(
    installDirectory,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "pathroster.cmd" : "pathroster",
  );
  const launcherStats = await lstat(launcher);
  assert.equal(launcherStats.isFile() || launcherStats.isSymbolicLink(), true);

  const runPathRoster = (args, expectedStatus = 0) => {
    const executable = process.platform === "win32" ? process.execPath : launcher;
    const executableArgs = process.platform === "win32"
      ? [installedCli, ...args]
      : args;
    const result = spawnSync(executable, executableArgs, {
      cwd: workDirectory,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    assert.equal(
      result.status,
      expectedStatus,
      `installed pathroster exited ${result.status}, expected ${expectedStatus}: ${result.stderr}`,
    );
    return result;
  };

  const version = runPathRoster(["--version"]);
  assert.equal(version.stdout, "0.1.0\n");
  assert.equal(version.stderr, "");
  const help = runPathRoster(["--help"]);
  assert.equal(
    help.stdout,
    `Usage:
  pathroster create <root> --output <manifest.json>
  pathroster verify <root> --manifest <manifest.json>
  pathroster --help
  pathroster --version
`,
  );
  assert.equal(help.stderr, "");

  const tree = join(workDirectory, "tree 目录");
  const gitDirectory = join(tree, ".git");
  const manifest = join(workDirectory, "tree 清单.json");
  await mkdir(gitDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(tree, "a.txt"), "alpha", "utf8"),
    writeFile(join(tree, "中.txt"), "multibyte", "utf8"),
    writeFile(join(gitDirectory, "ignored.txt"), "ignored", "utf8"),
  ]);

  const created = runPathRoster(["create", tree, "--output", manifest]);
  assert.equal(created.stdout, '{"fileCount":2}\n');
  assert.equal(created.stderr, "");
  const manifestValue = JSON.parse(await readFile(manifest, "utf8"));
  assert.deepEqual(manifestValue.files.map(({ path }) => path), ["a.txt", "中.txt"]);

  const matched = runPathRoster(["verify", tree, "--manifest", manifest]);
  assert.equal(matched.stdout, '{"missing":[],"unexpected":[],"modified":[]}\n');
  assert.equal(matched.stderr, "");

  await unlink(join(tree, "a.txt"));
  await writeFile(join(tree, "中.txt"), "changed", "utf8");
  await writeFile(join(tree, "z.txt"), "unexpected", "utf8");
  const differed = runPathRoster(["verify", tree, "--manifest", manifest], 1);
  assert.equal(
    differed.stdout,
    '{"missing":["a.txt"],"unexpected":["z.txt"],"modified":["中.txt"]}\n',
  );
  assert.equal(differed.stderr, "");

  console.log("Installed package smoke checks passed for pathroster 0.1.0.");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
