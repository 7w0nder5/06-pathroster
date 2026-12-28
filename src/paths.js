import path from "node:path";
import { PathRosterError } from "./errors.js";

const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:\//;

export function compareManifestPaths(left, right) {
  // Valid UTF-8 sorts by Unicode scalar value. UTF-16 string comparison
  // would incorrectly put supplementary characters before U+E000.
  if (left === right) return 0;
  const end = Math.min(left.length, right.length);
  for (let i = 0; i < end; i += 1) {
    const a = left.codePointAt(i);
    const b = right.codePointAt(i);
    if (a !== b) return a - b;
    if (a > 0xffff) i += 1;
  }
  return left.length - right.length;
}

export function validateManifestPath(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new PathRosterError("INVALID_MANIFEST_PATH", "manifest path must be a non-empty string");
  }
  if (Buffer.from(value, "utf8").toString("utf8") !== value) {
    throw new PathRosterError(
      "INVALID_MANIFEST_PATH",
      "manifest path must round-trip through UTF-8 without loss",
    );
  }
  if (value.includes("\0")) {
    throw new PathRosterError("INVALID_MANIFEST_PATH", "manifest path must not contain NUL");
  }
  if (value.includes("\\")) {
    throw new PathRosterError("INVALID_MANIFEST_PATH", "manifest path must use forward slashes");
  }
  if (value.startsWith("/") || WINDOWS_ABSOLUTE_PATTERN.test(value)) {
    throw new PathRosterError("INVALID_MANIFEST_PATH", "manifest path must be relative");
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new PathRosterError(
      "INVALID_MANIFEST_PATH",
      "manifest path must not contain empty, dot, or dot-dot segments",
    );
  }
  return value;
}

export function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === ""
    || (relative !== ".."
      && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative));
}
