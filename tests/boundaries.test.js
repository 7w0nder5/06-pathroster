import assert from "node:assert/strict";
import { appendFileSync, promises as fs } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import test from "node:test";
import { createManifest, verifyManifest } from "../src/core.js";
import { PathRosterError } from "../src/errors.js";
import { parseManifest } from "../src/manifest.js";
import { compareManifestPaths } from "../src/paths.js";
import {
  MAX_MANIFEST_BYTES,
  assertManifestSize,
  publishManifest,
  readManifestFile,
  resolveManifestInput,
  resolveManifestOutput,
} from "../src/output.js";
import { HASH_CONCURRENCY, resolveRoot, scanRoot } from "../src/scan.js";
import {
  assertCliError,
  runCli,
  sha256,
  temporaryDirectory,
} from "./helpers.js";

async function assertPathRosterRejects(action, code, message) {
  await assert.rejects(action, (error) => {
    assert.equal(error instanceof PathRosterError, true);
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    return true;
  });
}

async function makeRoot(t) {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "root");
  await fs.mkdir(root);
  return { workspace, root };
}

async function makeLink(t, target, link, type) {
  try {
    await fs.symlink(target, link, type);
    return true;
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "ENOSYS") {
      t.skip(`link creation is unavailable: ${error.code}`);
      return false;
    }
    throw error;
  }
}

test("existing output is never overwritten and leaves no temporary file", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const output = join(workspace, "manifest.json");
  await fs.writeFile(join(root, "file.txt"), "content", "utf8");
  await fs.writeFile(output, "sentinel", "utf8");

  await assertPathRosterRejects(
    createManifest(root, output),
    "OUTPUT_EXISTS",
    `output already exists: ${JSON.stringify(resolve(output))}`,
  );
  assert.equal(await fs.readFile(output, "utf8"), "sentinel");
  await assertPathRosterRejects(
    publishManifest(output, "replacement"),
    "OUTPUT_EXISTS",
    `output already exists: ${JSON.stringify(output)}`,
  );
  assert.equal(await fs.readFile(output, "utf8"), "sentinel");
  assert.deepEqual(
    (await fs.readdir(workspace)).filter((name) => name.startsWith(".pathroster-")),
    [],
  );
});

test("manifest path failures happen before directory traversal", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const output = join(workspace, "existing.json");
  await fs.writeFile(join(root, "file.txt"), "content", "utf8");
  await fs.writeFile(output, "sentinel", "utf8");

  const originalReaddir = fs.readdir.bind(fs);
  let traversalCount = 0;
  t.mock.method(fs, "readdir", async (...args) => {
    traversalCount += 1;
    return originalReaddir(...args);
  });

  await assert.rejects(createManifest(root, output), { code: "OUTPUT_EXISTS" });
  assert.equal(traversalCount, 0);
});

test("creation and verification reject manifests inside the root", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const inside = join(root, "manifest.json");
  await fs.writeFile(join(root, "file.txt"), "content", "utf8");

  await assertPathRosterRejects(
    createManifest(root, inside),
    "MANIFEST_INSIDE_ROOT",
    "manifest must be outside the root",
  );
  await assert.rejects(fs.stat(inside), { code: "ENOENT" });

  const external = join(workspace, "external.json");
  await createManifest(root, external);
  await fs.copyFile(external, inside);
  await assertPathRosterRejects(
    verifyManifest(root, inside),
    "MANIFEST_INSIDE_ROOT",
    "manifest must be outside the root",
  );
});

test("resolved output parents cannot redirect a manifest into the root", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const link = join(workspace, "root-link");
  if (!await makeLink(t, root, link, process.platform === "win32" ? "junction" : "dir")) {
    return;
  }
  const canonicalRoot = await fs.realpath(root);
  await assertPathRosterRejects(
    resolveManifestOutput(canonicalRoot, join(link, "manifest.json")),
    "MANIFEST_INSIDE_ROOT",
    "manifest must be outside the root",
  );
});

test("manifest input and output paths must have the required node types", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const canonicalRoot = await fs.realpath(root);
  const missing = join(workspace, "missing.json");
  await assertPathRosterRejects(
    resolveManifestInput(canonicalRoot, missing),
    "MISSING_MANIFEST",
    `manifest does not exist: ${JSON.stringify(resolve(missing))}`,
  );
  await assertPathRosterRejects(
    readManifestFile(missing),
    "INVALID_MANIFEST_FILE",
    `manifest must be a regular file and not a symbolic link: ${JSON.stringify(missing)}`,
  );

  const directory = join(workspace, "directory");
  await fs.mkdir(directory);
  await assertPathRosterRejects(
    resolveManifestInput(canonicalRoot, directory),
    "INVALID_MANIFEST_FILE",
    `manifest must be a regular file and not a symbolic link: ${JSON.stringify(resolve(directory))}`,
  );

  const parentFile = join(workspace, "not-a-directory");
  await fs.writeFile(parentFile, "file", "utf8");
  const manifestBelowFile = join(parentFile, "manifest.json");
  await assertPathRosterRejects(
    resolveManifestInput(canonicalRoot, manifestBelowFile),
    "MISSING_MANIFEST",
    `manifest does not exist: ${JSON.stringify(resolve(manifestBelowFile))}`,
  );
  await assertPathRosterRejects(
    resolveManifestOutput(canonicalRoot, join(parentFile, "manifest.json")),
    "INVALID_OUTPUT_DIRECTORY",
    `output directory is not a directory: ${JSON.stringify(parentFile)}`,
  );
});

test("manifest links are rejected rather than followed", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const target = join(workspace, "target.json");
  const link = join(workspace, "link.json");
  await fs.writeFile(target, '{"schemaVersion":1,"hashAlgorithm":"sha256","files":[]}\n');
  if (!await makeLink(t, target, link, "file")) {
    return;
  }
  const canonicalRoot = await fs.realpath(root);
  await assertPathRosterRejects(
    resolveManifestInput(canonicalRoot, link),
    "INVALID_MANIFEST_FILE",
    `manifest must be a regular file and not a symbolic link: ${JSON.stringify(resolve(link))}`,
  );
});

test("tree links and special nodes are rejected", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const target = join(workspace, "target.txt");
  const link = join(root, "link.txt");
  await fs.writeFile(target, "target", "utf8");
  if (await makeLink(t, target, link, "file")) {
    await assertPathRosterRejects(
      scanRoot(root),
      "UNSUPPORTED_NODE",
      'symbolic links are not supported at "link.txt"',
    );
    await fs.unlink(link);
  } else {
    return;
  }

  if (process.platform === "win32") {
    return;
  }
  const fifo = join(root, "pipe");
  const madeFifo = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
  if (madeFifo.error?.code === "ENOENT") {
    t.diagnostic("mkfifo is unavailable; special-node assertion skipped");
    return;
  }
  assert.equal(madeFifo.status, 0, madeFifo.stderr);
  await assertPathRosterRejects(
    scanRoot(root),
    "UNSUPPORTED_NODE",
    'special filesystem nodes are not supported at "pipe"',
  );
});

test("directory links in the tree are rejected", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const target = join(workspace, "target-directory");
  const link = join(root, "directory-link");
  await fs.mkdir(target);
  if (!await makeLink(
    t,
    target,
    link,
    process.platform === "win32" ? "junction" : "dir",
  )) {
    return;
  }
  await assertPathRosterRejects(
    scanRoot(root),
    "UNSUPPORTED_NODE",
    'symbolic links are not supported at "directory-link"',
  );
});

test("root must be an actual directory rather than a file or link", async (t) => {
  const workspace = await temporaryDirectory(t);
  const missing = join(workspace, "missing");
  await assertPathRosterRejects(
    resolveRoot(missing),
    "IO_ERROR",
    `unable to inspect root ${JSON.stringify(resolve(missing))}`,
  );

  const file = join(workspace, "file");
  await fs.writeFile(file, "x", "utf8");
  await assertPathRosterRejects(
    resolveRoot(file),
    "INVALID_ROOT",
    `root must be a directory and not a symbolic link: ${JSON.stringify(resolve(file))}`,
  );

  const directory = join(workspace, "directory");
  const link = join(workspace, "directory-link");
  await fs.mkdir(directory);
  if (!await makeLink(t, directory, link, process.platform === "win32" ? "junction" : "dir")) {
    return;
  }
  await assertPathRosterRejects(
    resolveRoot(link),
    "INVALID_ROOT",
    `root must be a directory and not a symbolic link: ${JSON.stringify(resolve(link))}`,
  );
});

test("non-UTF-8 filesystem names fail on byte-name platforms", async (t) => {
  if (process.platform === "win32") {
    t.skip("Windows paths do not expose arbitrary byte names");
    return;
  }
  const { root } = await makeRoot(t);
  const invalidPath = Buffer.concat([
    Buffer.from(root),
    Buffer.from("/"),
    Buffer.from([0xff]),
  ]);
  try {
    await fs.writeFile(invalidPath, "x");
  } catch (error) {
    if (error?.code === "EILSEQ") {
      t.skip("filesystem rejects non-UTF-8 byte names with EILSEQ");
      return;
    }
    throw error;
  }
  await assertPathRosterRejects(
    scanRoot(root),
    "INVALID_UTF8_NAME",
    'filesystem name below "." is not valid UTF-8',
  );
});

test("large files are hashed through a fixed-size streaming buffer", async (t) => {
  const { root } = await makeRoot(t);
  const content = Buffer.alloc(2 * 1024 * 1024, 0x5a);
  await fs.writeFile(join(root, "large.bin"), content);

  const originalAllocUnsafe = Buffer.allocUnsafe;
  const allocations = [];
  Buffer.allocUnsafe = function trackedAllocUnsafe(size) {
    allocations.push(size);
    return originalAllocUnsafe(size);
  };
  let result;
  try {
    result = await scanRoot(root);
  } finally {
    Buffer.allocUnsafe = originalAllocUnsafe;
  }

  assert.deepEqual(result.files, [{
    path: "large.bin",
    size: content.length,
    sha256: sha256(content),
  }]);
  assert.equal(allocations.includes(64 * 1024), true);
  assert.equal(allocations.every((size) => size <= 64 * 1024), true);
});

test("premature EOF cannot produce a manifest with a truncated digest", async (t) => {
  const { root } = await makeRoot(t);
  await fs.writeFile(join(root, "short"), "abcd");
  const open = fs.open.bind(fs);
  t.mock.method(fs, "open", async (...args) => {
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    handle.read = (buffer, offset, length, position) => position === 0
      ? read(buffer, offset, 2, position)
      : Promise.resolve({ bytesRead: 0, buffer });
    return handle;
  });
  await assert.rejects(scanRoot(root), { code: "SCAN_CHANGED" });
});

test("a growing file is rejected on the first extra byte", async (t) => {
  const { root } = await makeRoot(t);
  const target = join(root, "append.log");
  await fs.writeFile(target, "abc");
  const open = fs.open.bind(fs);
  const requests = [];
  t.mock.method(fs, "open", async (...args) => {
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    handle.read = async (buffer, offset, length, position) => {
      requests.push([buffer.length, length]);
      if (position === 0) appendFileSync(target, "more data");
      return read(buffer, offset, length, position);
    };
    return handle;
  });
  await assert.rejects(scanRoot(root), { code: "SCAN_CHANGED" });
  assert.deepEqual(requests, [[4, 4]]);
});

test("ordinary files are hashed with a fixed concurrency limit", async (t) => {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "root");
  await fs.mkdir(root);
  await Promise.all(Array.from({ length: HASH_CONCURRENCY * 2 }, (_, index) =>
    fs.writeFile(join(root, `file-${index}.txt`), `content-${index}`, "utf8")));

  const originalOpen = fs.open.bind(fs);
  let activeReads = 0;
  let highestActiveReads = 0;
  t.mock.method(fs, "open", async (...args) => {
    const handle = await originalOpen(...args);
    if (!String(args[0]).includes("file-")) return handle;
    const originalRead = handle.read.bind(handle);
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read") {
          return async (...readArgs) => {
            activeReads += 1;
            highestActiveReads = Math.max(highestActiveReads, activeReads);
            await new Promise((resolveRead) => setImmediate(resolveRead));
            try {
              return await originalRead(...readArgs);
            } finally {
              activeReads -= 1;
            }
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });

  const result = await scanRoot(root);
  assert.equal(result.files.length, HASH_CONCURRENCY * 2);
  assert.equal(highestActiveReads, HASH_CONCURRENCY);
});

test("large inventories encode each manifest path once for final ordering", async (t) => {
  const { root } = await makeRoot(t);
  const fileCount = 64;
  await Promise.all(Array.from({ length: fileCount }, (_, index) =>
    fs.writeFile(join(root, `file-${index}.txt`), `${index}`, "utf8")));

  const originalFrom = Buffer.from;
  let fileNameEncodings = 0;
  Buffer.from = function trackedFrom(value, ...args) {
    if (typeof value === "string" && /^file-\d+\.txt$/.test(value)) {
      fileNameEncodings += 1;
    }
    return originalFrom(value, ...args);
  };
  let result;
  try {
    result = await scanRoot(root);
  } finally {
    Buffer.from = originalFrom;
  }

  assert.equal(result.files.length, fileCount);
  // Name decoding and manifest-path validation each encode once; ordering adds one.
  assert.equal(fileNameEncodings, fileCount * 3);
  assert.deepEqual(
    result.files.map(({ path }) => path),
    [...result.files.map(({ path }) => path)].sort(compareManifestPaths),
  );
});

test("a failed hash batch drains active files and does not start the next batch", async (t) => {
  const workspace = await temporaryDirectory(t);
  const root = join(workspace, "root");
  await fs.mkdir(root);
  await Promise.all(Array.from({ length: HASH_CONCURRENCY + 1 }, (_, index) =>
    fs.writeFile(join(root, `file-${index}.txt`), `content-${index}`, "utf8")));

  const originalOpen = fs.open.bind(fs);
  let releaseInFlight;
  let markInFlightStarted;
  const inFlightGate = new Promise((resolveGate) => { releaseInFlight = resolveGate; });
  const inFlightStarted = new Promise((resolveStarted) => { markInFlightStarted = resolveStarted; });
  const openedFiles = [];
  let inFlightFinished = false;
  t.mock.method(fs, "open", async (...args) => {
    const handle = await originalOpen(...args);
    const filename = String(args[0]);
    if (!filename.includes("file-")) return handle;
    openedFiles.push(filename);
    const originalRead = handle.read.bind(handle);
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read") {
          return async (...readArgs) => {
            if (filename.endsWith("file-0.txt")) {
              await inFlightStarted;
              const error = new Error("forced read failure");
              error.code = "EIO";
              throw error;
            }
            if (filename.endsWith("file-1.txt")) {
              markInFlightStarted();
              await inFlightGate;
              inFlightFinished = true;
            }
            return originalRead(...readArgs);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });

  let settled = false;
  const scan = scanRoot(root);
  scan.then(
    () => { settled = true; },
    () => { settled = true; },
  );
  await inFlightStarted;
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  assert.equal(settled, false);
  assert.equal(openedFiles.some((file) => file.endsWith("file-4.txt")), false);

  releaseInFlight();
  await assert.rejects(scan, (error) => error.code === "IO_ERROR");
  assert.equal(inFlightFinished, true);
  assert.equal(openedFiles.some((file) => file.endsWith("file-4.txt")), false);
});

test("a file mutation observed during hashing fails the scan", async (t) => {
  const { root } = await makeRoot(t);
  const file = join(root, "changing.bin");
  await fs.writeFile(file, Buffer.alloc(128 * 1024, 0x31));
  const canonicalFile = await fs.realpath(file);

  const originalOpen = fs.open;
  let changed = false;
  fs.open = async function openAndMutate(target, ...args) {
    const handle = await originalOpen.call(this, target, ...args);
    if (target === canonicalFile) {
      const originalRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        const result = await originalRead(...readArgs);
        if (!changed && result.bytesRead > 0) {
          changed = true;
          appendFileSync(file, "x");
        }
        return result;
      };
    }
    return handle;
  };
  try {
    await assertPathRosterRejects(
      scanRoot(root),
      "SCAN_CHANGED",
      'tree changed while scanning "changing.bin"',
    );
  } finally {
    fs.open = originalOpen;
  }
  assert.equal(changed, true);
});

test("manifest input enforces strict UTF-8 and the exact byte limit", async (t) => {
  const { workspace } = await makeRoot(t);
  const manifest = join(workspace, "manifest.json");
  await fs.writeFile(manifest, Buffer.from([0xff]));
  await assertPathRosterRejects(
    readManifestFile(manifest),
    "INVALID_MANIFEST_UTF8",
    "manifest is not valid UTF-8",
  );

  await fs.writeFile(manifest, Buffer.alloc(MAX_MANIFEST_BYTES, 0x20));
  const source = await readManifestFile(manifest);
  assert.equal(Buffer.byteLength(source, "utf8"), MAX_MANIFEST_BYTES);
  assert.throws(
    () => parseManifest(source),
    (error) => error.code === "INVALID_MANIFEST_JSON"
      && error.message === `manifest is not valid JSON at offset ${MAX_MANIFEST_BYTES}`,
  );

  await fs.appendFile(manifest, " ");
  await assertPathRosterRejects(
    readManifestFile(manifest),
    "MANIFEST_TOO_LARGE",
    `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
  );
});

test("generated manifest size is checked before any file is created", async (t) => {
  const workspace = await temporaryDirectory(t);
  const allowed = "a".repeat(MAX_MANIFEST_BYTES);
  const tooLarge = `${allowed}a`;
  assert.doesNotThrow(() => assertManifestSize(allowed));
  assert.throws(
    () => assertManifestSize(tooLarge),
    (error) => error.code === "MANIFEST_TOO_LARGE"
      && error.message === `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
  );

  const output = join(workspace, "manifest.json");
  await assertPathRosterRejects(
    publishManifest(output, tooLarge),
    "MANIFEST_TOO_LARGE",
    `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
  );
  assert.deepEqual(await fs.readdir(workspace), []);
});

test("manifest changes during a bounded read are rejected", async (t) => {
  const { workspace } = await makeRoot(t);
  const manifest = join(workspace, "manifest.json");
  await fs.writeFile(manifest, Buffer.alloc(128 * 1024, 0x20));

  const originalOpen = fs.open;
  let changed = false;
  fs.open = async function openAndMutate(target, ...args) {
    const handle = await originalOpen.call(this, target, ...args);
    if (target === manifest) {
      const originalRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        const result = await originalRead(...readArgs);
        if (!changed && result.bytesRead > 0) {
          changed = true;
          appendFileSync(manifest, "x");
        }
        return result;
      };
    }
    return handle;
  };
  try {
    await assertPathRosterRejects(
      readManifestFile(manifest),
      "MANIFEST_CHANGED",
      "manifest changed while being read",
    );
  } finally {
    fs.open = originalOpen;
  }
  assert.equal(changed, true);
});

test("manifest reading reuses one buffer with bounded read requests", async (t) => {
  const { workspace } = await makeRoot(t);
  const manifest = join(workspace, "manifest.json");
  await fs.writeFile(manifest, Buffer.alloc(200_000, 0x20));

  const originalOpen = fs.open;
  const readBuffers = new Set();
  let largestRequest = 0;
  fs.open = async function openAndInspect(target, ...args) {
    const handle = await originalOpen.call(this, target, ...args);
    if (target === manifest) {
      const originalRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        readBuffers.add(readArgs[0]);
        largestRequest = Math.max(largestRequest, readArgs[2]);
        return originalRead(...readArgs);
      };
    }
    return handle;
  };
  try {
    assert.equal((await readManifestFile(manifest)).length, 200_000);
  } finally {
    fs.open = originalOpen;
  }
  assert.equal(readBuffers.size, 1);
  assert.equal(largestRequest, 64 * 1024);
});

test("CLI rejects duplicate members, dangerous paths, and oversized manifests", async (t) => {
  const { workspace, root } = await makeRoot(t);
  const manifest = join(workspace, "manifest.json");
  const emptyHash = sha256("");

  await fs.writeFile(
    manifest,
    '{"schemaVersion":1,"schemaVersion":1,"hashAlgorithm":"sha256","files":[]}',
    "utf8",
  );
  assertCliError(
    await runCli(["verify", root, "--manifest", manifest]),
    'manifest contains duplicate object member "schemaVersion"',
  );

  await fs.writeFile(
    manifest,
    `{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":"../escape","size":0,"sha256":"${emptyHash}"}]}`,
    "utf8",
  );
  assertCliError(
    await runCli(["verify", root, "--manifest", manifest]),
    "manifest path must not contain empty, dot, or dot-dot segments",
  );

  await fs.writeFile(manifest, Buffer.alloc(MAX_MANIFEST_BYTES + 1, 0x20));
  assertCliError(
    await runCli(["verify", root, "--manifest", manifest]),
    `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
  );
});
