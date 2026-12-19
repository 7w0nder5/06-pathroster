import { parseManifest, serializeManifest } from "./manifest.js";
import {
  publishManifest,
  readManifestFile,
  resolveManifestInput,
  resolveManifestOutput,
} from "./output.js";
import { compareManifestPaths } from "./paths.js";
import { resolveRoot, scanResolvedRoot } from "./scan.js";

function sorted(values) {
  return values.sort(compareManifestPaths);
}

export function compareFiles(expectedFiles, actualFiles) {
  // Both the manifest parser and directory scanner guarantee unique paths.
  const remaining = new Map();
  for (const entry of actualFiles) remaining.set(entry.path, entry);
  const missing = [];
  const modified = [];

  for (const { path, size, sha256 } of expectedFiles) {
    const actual = remaining.get(path);
    if (!actual) {
      missing.push(path);
      continue;
    }
    remaining.delete(path);
    if (size !== actual.size || sha256 !== actual.sha256) modified.push(path);
  }

  return {
    missing: sorted(missing),
    unexpected: sorted([...remaining.keys()]),
    modified: sorted(modified),
  };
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
  return compareFiles(manifest.files, files);
}
