import path from "node:path";
import { PathRosterError } from "./errors.js";

const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:\//;

export function compareManifestPaths(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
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
