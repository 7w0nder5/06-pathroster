import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";
import { PathRosterError, ioFailure, quoted } from "./errors.js";
import { isInside, validateManifestPath } from "./paths.js";

const HASH_BUFFER_SIZE = 64 * 1024;
export const HASH_CONCURRENCY = 4;
const DOT_GIT = Buffer.from(".git", "utf8");

function strictName(nameBuffer, relativeDirectory) {
  let name;
  try {
    name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nameBuffer);
  } catch (cause) {
    throw new PathRosterError(
      "INVALID_UTF8_NAME",
      `filesystem name below ${quoted(relativeDirectory || ".")} is not valid UTF-8`,
      { cause },
    );
  }
  if (!Buffer.from(name, "utf8").equals(nameBuffer)) {
    throw new PathRosterError(
      "INVALID_UTF8_NAME",
      `filesystem name below ${quoted(relativeDirectory || ".")} is not lossless UTF-8`,
    );
  }
  return name;
}

function snapshot(stats) {
  return {
    dev: stats.dev,
    ino: stats.ino,
    mode: stats.mode,
    size: stats.size,
    mtimeNs: stats.mtimeNs,
    ctimeNs: stats.ctimeNs,
  };
}

function sameSnapshot(left, right) {
  const a = snapshot(left);
  const b = snapshot(right);
  return Object.keys(a).every((key) => a[key] === b[key]);
}

function changed(relativePath) {
  return new PathRosterError(
    "SCAN_CHANGED",
    `tree changed while scanning ${quoted(relativePath || ".")}`,
  );
}

async function lstatForScan(nativePath, relativePath) {
  try {
    return await fs.lstat(nativePath, { bigint: true });
  } catch (cause) {
    if (cause?.code === "ENOENT") {
      throw changed(relativePath);
    }
    throw ioFailure("unable to inspect", relativePath || ".", cause);
  }
}

async function realpathForScan(nativePath, relativePath, root) {
  let resolved;
  try {
    resolved = await fs.realpath(nativePath);
  } catch (cause) {
    if (cause?.code === "ENOENT") {
      throw changed(relativePath);
    }
    throw ioFailure("unable to resolve", relativePath || ".", cause);
  }
  if (!isInside(root, resolved)) {
    throw new PathRosterError(
      "PATH_ESCAPES_ROOT",
      `path escapes the root at ${quoted(relativePath || ".")}`,
    );
  }
  return resolved;
}

function compareEntryNames(left, right) {
  return Buffer.compare(left.name, right.name);
}

function sameEntryNames(left, right) {
  return left.length === right.length
    && left.every((entry, index) => entry.name.equals(right[index].name));
}

async function readDirectory(nativePath, relativePath) {
  try {
    const entries = await fs.readdir(nativePath, {
      encoding: "buffer",
      withFileTypes: true,
    });
    return entries.sort(compareEntryNames);
  } catch (cause) {
    if (cause?.code === "ENOENT" || cause?.code === "ENOTDIR") {
      throw changed(relativePath);
    }
    throw ioFailure("unable to read directory", relativePath || ".", cause);
  }
}

async function hashFile(nativePath, relativePath, firstStats, root) {
  await realpathForScan(nativePath, relativePath, root);
  const noFollow = Number.isInteger(constants.O_NOFOLLOW) ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await fs.open(nativePath, constants.O_RDONLY | noFollow);
  } catch (cause) {
    if (cause?.code === "ENOENT" || cause?.code === "ELOOP") {
      throw changed(relativePath);
    }
    throw ioFailure("unable to open", relativePath, cause);
  }

  try {
    const openedStats = await handle.stat({ bigint: true });
    const pathStats = await lstatForScan(nativePath, relativePath);
    if (
      !openedStats.isFile()
      || pathStats.isSymbolicLink()
      || !sameSnapshot(firstStats, openedStats)
      || !sameSnapshot(openedStats, pathStats)
    ) {
      throw changed(relativePath);
    }

    if (openedStats.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new PathRosterError(
        "FILE_TOO_LARGE",
        `file size exceeds the manifest safe-integer range at ${quoted(relativePath)}`,
      );
    }

    const hash = createHash("sha256");
    const expectedSize = Number(openedStats.size);
    const buffer = Buffer.allocUnsafe(Math.min(HASH_BUFFER_SIZE, expectedSize + 1));
    let position = 0;
    while (true) {
      // Probe at most one byte past the snapshot, even for a growing log.
      const capacity = Math.min(buffer.length, expectedSize - position + 1);
      const { bytesRead } = await handle.read(buffer, 0, capacity, position);
      if (bytesRead === 0) {
        if (position !== expectedSize) throw changed(relativePath);
        break;
      }
      if (bytesRead > expectedSize - position) throw changed(relativePath);
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }

    const finalHandleStats = await handle.stat({ bigint: true });
    const finalPathStats = await lstatForScan(nativePath, relativePath);
    if (
      finalPathStats.isSymbolicLink()
      || !sameSnapshot(openedStats, finalHandleStats)
      || !sameSnapshot(openedStats, finalPathStats)
    ) {
      throw changed(relativePath);
    }
    await realpathForScan(nativePath, relativePath, root);

    const result = {
      path: relativePath,
      size: expectedSize,
      sha256: hash.digest("hex"),
    };
    try {
      await handle.close();
      handle = null;
    } catch (cause) {
      throw ioFailure("unable to close", relativePath, cause);
    }
    return result;
  } catch (error) {
    if (error instanceof PathRosterError) {
      throw error;
    }
    throw ioFailure("unable to read", relativePath, error);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Keep the primary read or validation failure.
      }
    }
  }
}

async function hashFileBatch(batch, root, files) {
  if (batch.length === 0) return;
  const work = batch.splice(0, batch.length);
  const results = await Promise.allSettled(work.map((entry) => hashFile(
    entry.nativePath,
    entry.relativePath,
    entry.stats,
    root,
  )));
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
    files.push(result.value);
  }
}

async function visitDirectory(nativePath, segments, root, files) {
  const relativeDirectory = segments.join("/");
  const firstStats = await lstatForScan(nativePath, relativeDirectory);
  if (firstStats.isSymbolicLink() || !firstStats.isDirectory()) {
    throw new PathRosterError(
      "UNSUPPORTED_NODE",
      `expected a directory at ${quoted(relativeDirectory || ".")}`,
    );
  }
  await realpathForScan(nativePath, relativeDirectory, root);
  const firstEntries = await readDirectory(nativePath, relativeDirectory);
  const fileBatch = [];

  for (const entry of firstEntries) {
    if (segments.length === 0 && entry.name.equals(DOT_GIT)) {
      continue;
    }

    const name = strictName(entry.name, relativeDirectory);
    const childSegments = [...segments, name];
    const relativePath = validateManifestPath(childSegments.join("/"));
    const childPath = path.join(nativePath, name);
    const childStats = await lstatForScan(childPath, relativePath);

    if (childStats.isSymbolicLink()) {
      await hashFileBatch(fileBatch, root, files);
      throw new PathRosterError(
        "UNSUPPORTED_NODE",
        `symbolic links are not supported at ${quoted(relativePath)}`,
      );
    }
    if (childStats.isDirectory()) {
      await hashFileBatch(fileBatch, root, files);
      await visitDirectory(childPath, childSegments, root, files);
      continue;
    }
    if (childStats.isFile()) {
      fileBatch.push({ nativePath: childPath, relativePath, stats: childStats });
      if (fileBatch.length === HASH_CONCURRENCY) {
        await hashFileBatch(fileBatch, root, files);
      }
      continue;
    }
    await hashFileBatch(fileBatch, root, files);
    throw new PathRosterError(
      "UNSUPPORTED_NODE",
      `special filesystem nodes are not supported at ${quoted(relativePath)}`,
    );
  }
  await hashFileBatch(fileBatch, root, files);

  const finalEntries = await readDirectory(nativePath, relativeDirectory);
  const finalStats = await lstatForScan(nativePath, relativeDirectory);
  if (
    finalStats.isSymbolicLink()
    || !finalStats.isDirectory()
    || !sameSnapshot(firstStats, finalStats)
    || !sameEntryNames(firstEntries, finalEntries)
  ) {
    throw changed(relativeDirectory);
  }
  await realpathForScan(nativePath, relativeDirectory, root);
}

export async function resolveRoot(rootInput) {
  const absolute = path.resolve(rootInput);
  let firstStats;
  try {
    firstStats = await fs.lstat(absolute, { bigint: true });
  } catch (cause) {
    throw ioFailure("unable to inspect root", absolute, cause);
  }
  if (firstStats.isSymbolicLink() || !firstStats.isDirectory()) {
    throw new PathRosterError(
      "INVALID_ROOT",
      `root must be a directory and not a symbolic link: ${quoted(absolute)}`,
    );
  }

  let realRoot;
  try {
    realRoot = await fs.realpath(absolute);
  } catch (cause) {
    if (cause?.code === "ENOENT") {
      throw changed(".");
    }
    throw ioFailure("unable to resolve root", absolute, cause);
  }
  const finalStats = await lstatForScan(realRoot, ".");
  if (!finalStats.isDirectory() || !sameSnapshot(firstStats, finalStats)) {
    throw changed(".");
  }
  return realRoot;
}

export async function scanResolvedRoot(root) {
  const files = [];
  await visitDirectory(root, [], root, files);
  const orderedFiles = files
    .map((file) => ({ file, pathBytes: Buffer.from(file.path, "utf8") }))
    .sort((left, right) => Buffer.compare(left.pathBytes, right.pathBytes))
    .map(({ file }) => file);
  return { root, files: orderedFiles };
}

export async function scanRoot(rootInput) {
  return scanResolvedRoot(await resolveRoot(rootInput));
}
