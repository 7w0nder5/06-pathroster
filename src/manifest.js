import { PathRosterError } from "./errors.js";
import { parseStrictJson } from "./json.js";
import { compareManifestPaths, validateManifestPath } from "./paths.js";

const TOP_LEVEL_FIELDS = ["schemaVersion", "hashAlgorithm", "files"];
const FILE_FIELDS = ["path", "size", "sha256"];
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const UNSIGNED_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;

function requireObject(node, label) {
  if (node?.type !== "object") {
    throw new PathRosterError("INVALID_MANIFEST_SCHEMA", `${label} must be an object`);
  }
  return node;
}

function requireExactFields(node, fields, label) {
  if (
    node.members.length !== fields.length
    || fields.some((field) => !node.byKey.has(field))
  ) {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      `${label} must contain exactly ${fields.join(", ")}`,
    );
  }
}

function memberValue(node, key) {
  return node.byKey.get(key).value;
}

function parseFileEntry(node, index) {
  const label = `manifest files[${index}]`;
  requireObject(node, label);
  requireExactFields(node, FILE_FIELDS, label);

  const pathNode = memberValue(node, "path");
  if (pathNode.type !== "string") {
    throw new PathRosterError("INVALID_MANIFEST_SCHEMA", `${label}.path must be a string`);
  }
  const filePath = validateManifestPath(pathNode.value);

  const sizeNode = memberValue(node, "size");
  if (sizeNode.type !== "number" || !UNSIGNED_INTEGER_PATTERN.test(sizeNode.raw)) {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      `${label}.size must be a non-negative integer`,
    );
  }
  const size = Number(sizeNode.raw);
  if (!Number.isSafeInteger(size)) {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      `${label}.size must be a safe integer`,
    );
  }

  const shaNode = memberValue(node, "sha256");
  if (shaNode.type !== "string" || !SHA256_PATTERN.test(shaNode.value)) {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      `${label}.sha256 must be 64 lowercase hexadecimal characters`,
    );
  }

  return { path: filePath, size, sha256: shaNode.value };
}

export function parseManifest(source) {
  const root = requireObject(parseStrictJson(source), "manifest");
  requireExactFields(root, TOP_LEVEL_FIELDS, "manifest");

  const versionNode = memberValue(root, "schemaVersion");
  if (versionNode.type !== "number" || versionNode.raw !== "1") {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      "manifest schemaVersion must be 1",
    );
  }

  const algorithmNode = memberValue(root, "hashAlgorithm");
  if (algorithmNode.type !== "string" || algorithmNode.value !== "sha256") {
    throw new PathRosterError(
      "INVALID_MANIFEST_SCHEMA",
      'manifest hashAlgorithm must be "sha256"',
    );
  }

  const filesNode = memberValue(root, "files");
  if (filesNode.type !== "array") {
    throw new PathRosterError("INVALID_MANIFEST_SCHEMA", "manifest files must be an array");
  }

  const files = filesNode.items.map(parseFileEntry);
  const seen = new Set();
  for (let index = 0; index < files.length; index += 1) {
    const entry = files[index];
    if (seen.has(entry.path)) {
      throw new PathRosterError(
        "DUPLICATE_MANIFEST_PATH",
        `manifest contains duplicate path ${JSON.stringify(entry.path)}`,
      );
    }
    seen.add(entry.path);
    if (index > 0 && compareManifestPaths(files[index - 1].path, entry.path) >= 0) {
      throw new PathRosterError(
        "UNSORTED_MANIFEST",
        "manifest files must be sorted by UTF-8 path bytes",
      );
    }
  }

  return { schemaVersion: 1, hashAlgorithm: "sha256", files };
}

export function serializeManifest(files) {
  return `${JSON.stringify({ schemaVersion: 1, hashAlgorithm: "sha256", files }, null, 2)}\n`;
}
