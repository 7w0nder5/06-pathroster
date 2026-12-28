import { parseManifest, serializeManifest } from "./manifest.js";
import {
  publishManifest,
  readManifestFile,
  resolveManifestInput,
  resolveManifestOutput,
} from "./output.js";
import { compareManifestPaths } from "./paths.js";
import { resolveRoot, scanResolvedRoot } from "./scan.js";

function ordered(input) {
  // Consume one-shot iterables once. Sorted arrays already support indexed reads.
  const entries = Array.isArray(input) ? input : [...input];
  for (let i = 1; i < entries.length; i += 1) {
    if (compareManifestPaths(entries[i - 1].path, entries[i].path) > 0) {
      const copy = entries === input ? entries.slice() : entries;
      return copy.sort((a, b) => compareManifestPaths(a.path, b.path));
    }
  }
  return entries;
}

export function compareFiles(expectedFiles, actualFiles) {
  // External callers can supply unsorted snapshots. Never reorder their arrays.
  return compareOrdered(ordered(expectedFiles), ordered(actualFiles));
}

function compareOrdered(expected, actual) {
  const missing = [];
  const unexpected = [];
  const modified = [];
  let i = 0;
  let j = 0;
  while (i < expected.length && j < actual.length) {
    const a = expected[i];
    const b = actual[j];
    const order = compareManifestPaths(a.path, b.path);
    if (order < 0) {
      missing.push(a.path);
      i += 1;
    } else if (order > 0) {
      unexpected.push(b.path);
      j += 1;
    } else {
      if (a.size !== b.size || a.sha256 !== b.sha256) modified.push(a.path);
      i += 1;
      j += 1;
    }
  }
  while (i < expected.length) missing.push(expected[i++].path);
  while (j < actual.length) unexpected.push(actual[j++].path);
  return { missing, unexpected, modified };
}

export async function createManifest(rootInput, outputInput) {
  const root = await resolveRoot(rootInput);
  const output = await resolveManifestOutput(root, outputInput);
  const { files } = await scanResolvedRoot(root);
  await publishManifest(output, serializeManifest(files));
  return { fileCount: files.length };
}

export async function verifyManifest(rootInput, manifestInput) {
  const root = await resolveRoot(rootInput);
  const manifestPath = await resolveManifestInput(root, manifestInput);
  const manifest = parseManifest(await readManifestFile(manifestPath));
  const { files } = await scanResolvedRoot(root);
  // Both producers guarantee unique paths in increasing UTF-8 byte order.
  return compareOrdered(manifest.files, files);
}
