import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";
import { PathRosterError, ioFailure, quoted } from "./errors.js";
import { isInside } from "./paths.js";

export const MAX_MANIFEST_BYTES = 16_777_216;
const READ_BUFFER_BYTES = 64 * 1024;

export function assertManifestSize(content) {
  if (Buffer.byteLength(content, "utf8") > MAX_MANIFEST_BYTES) {
    throw new PathRosterError(
      "MANIFEST_TOO_LARGE",
      `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
    );
  }
}

function sameFileSnapshot(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function existingLstat(target) {
  try {
    return await fs.lstat(target, { bigint: true });
  } catch (cause) {
    if (cause?.code === "ENOENT" || cause?.code === "ENOTDIR") {
      return null;
    }
    throw ioFailure("unable to inspect", target, cause);
  }
}

async function canonicalExternalTarget(root, targetInput, requireExisting) {
  const absolute = path.resolve(targetInput);
  const existing = await existingLstat(absolute);

  if (requireExisting) {
    if (!existing) {
      throw new PathRosterError("MISSING_MANIFEST", `manifest does not exist: ${quoted(absolute)}`);
    }
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new PathRosterError(
        "INVALID_MANIFEST_FILE",
        `manifest must be a regular file and not a symbolic link: ${quoted(absolute)}`,
      );
    }
    let realTarget;
    try {
      realTarget = await fs.realpath(absolute);
    } catch (cause) {
      throw ioFailure("unable to resolve manifest", absolute, cause);
    }
    if (isInside(root, realTarget)) {
      throw new PathRosterError("MANIFEST_INSIDE_ROOT", "manifest must be outside the root");
    }
    return realTarget;
  }

  if (existing) {
    throw new PathRosterError("OUTPUT_EXISTS", `output already exists: ${quoted(absolute)}`);
  }
  const parent = path.dirname(absolute);
  let realParent;
  try {
    realParent = await fs.realpath(parent);
  } catch (cause) {
    throw ioFailure("unable to resolve output directory", parent, cause);
  }
  const parentStats = await existingLstat(realParent);
  if (!parentStats?.isDirectory()) {
    throw new PathRosterError(
      "INVALID_OUTPUT_DIRECTORY",
      `output directory is not a directory: ${quoted(parent)}`,
    );
  }
  const target = path.join(realParent, path.basename(absolute));
  if (isInside(root, target)) {
    throw new PathRosterError("MANIFEST_INSIDE_ROOT", "manifest must be outside the root");
  }
  return target;
}

export async function resolveManifestInput(root, manifestInput) {
  return canonicalExternalTarget(root, manifestInput, true);
}

export async function resolveManifestOutput(root, outputInput) {
  return canonicalExternalTarget(root, outputInput, false);
}

export async function readManifestFile(target) {
  const initialStats = await existingLstat(target);
  if (!initialStats || initialStats.isSymbolicLink() || !initialStats.isFile()) {
    throw new PathRosterError(
      "INVALID_MANIFEST_FILE",
      `manifest must be a regular file and not a symbolic link: ${quoted(target)}`,
    );
  }
  if (initialStats.size > BigInt(MAX_MANIFEST_BYTES)) {
    throw new PathRosterError(
      "MANIFEST_TOO_LARGE",
      `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
    );
  }

  const noFollow = Number.isInteger(constants.O_NOFOLLOW) ? constants.O_NOFOLLOW : 0;
  let handle;
  let bytes;
  try {
    handle = await fs.open(target, constants.O_RDONLY | noFollow);
  } catch (cause) {
    throw ioFailure("unable to open manifest", target, cause);
  }

  try {
    const openedStats = await handle.stat({ bigint: true });
    const pathStats = await fs.lstat(target, { bigint: true });
    if (
      !openedStats.isFile()
      || pathStats.isSymbolicLink()
      || !sameFileSnapshot(initialStats, openedStats)
      || !sameFileSnapshot(openedStats, pathStats)
    ) {
      throw new PathRosterError("MANIFEST_CHANGED", "manifest changed while being opened");
    }

    const expectedSize = Number(openedStats.size);
    const buffer = Buffer.allocUnsafe(Math.min(MAX_MANIFEST_BYTES + 1, expectedSize + 1));
    let total = 0;
    while (total < buffer.length) {
      const capacity = Math.min(READ_BUFFER_BYTES, buffer.length - total);
      const { bytesRead } = await handle.read(buffer, total, capacity, total);
      if (bytesRead === 0) {
        break;
      }
      total += bytesRead;
      if (total > MAX_MANIFEST_BYTES) {
        throw new PathRosterError(
          "MANIFEST_TOO_LARGE",
          `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
        );
      }
    }

    const finalHandleStats = await handle.stat({ bigint: true });
    const finalPathStats = await fs.lstat(target, { bigint: true });
    if (
      finalPathStats.isSymbolicLink()
      || !sameFileSnapshot(openedStats, finalHandleStats)
      || !sameFileSnapshot(openedStats, finalPathStats)
      || BigInt(total) !== openedStats.size
    ) {
      throw new PathRosterError("MANIFEST_CHANGED", "manifest changed while being read");
    }

    try {
      await handle.close();
      handle = null;
    } catch (cause) {
      throw ioFailure("unable to close manifest", target, cause);
    }

    bytes = buffer.subarray(0, total);
  } catch (cause) {
    if (cause instanceof PathRosterError) {
      throw cause;
    }
    throw ioFailure("unable to read manifest", target, cause);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Keep the primary manifest read or validation failure.
      }
    }
  }

  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (cause) {
    throw new PathRosterError(
      "INVALID_MANIFEST_UTF8",
      "manifest is not valid UTF-8",
      { cause },
    );
  }
}

export async function publishManifest(target, content) {
  assertManifestSize(content);
  const temporary = path.join(
    path.dirname(target),
    `.pathroster-${process.pid}-${randomUUID()}.tmp`,
  );
  let handle;
  let temporaryCreated = false;
  let linkingTarget = false;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    temporaryCreated = true;
    await handle.writeFile(content, { encoding: "utf8" });
    await handle.sync();
    await handle.close();
    handle = null;
    linkingTarget = true;
    await fs.link(temporary, target);
    linkingTarget = false;
    try {
      await fs.unlink(temporary);
      temporaryCreated = false;
    } catch {
      // The no-overwrite publish already succeeded. Cleanup is retried below.
    }
  } catch (cause) {
    if (linkingTarget && cause?.code === "EEXIST") {
      throw new PathRosterError("OUTPUT_EXISTS", `output already exists: ${quoted(target)}`);
    }
    throw ioFailure("unable to publish manifest", target, cause);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Cleanup below remains best effort.
      }
    }
    if (temporaryCreated) {
      try {
        await fs.unlink(temporary);
      } catch {
        // Do not replace the primary failure with a cleanup failure.
      }
    }
  }
}
