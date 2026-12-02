import { parseManifest, serializeManifest } from "./manifest.js";
import {
  publishManifest,
  readManifestFile,
  resolveManifestInput,
  resolveManifestOutput,
} from "./output.js";
import { compareManifestPaths } from "./paths.js";
import { scanRoot } from "./scan.js";

function sorted(values) {
  return values.sort(compareManifestPaths);
}

export function compareFiles(expectedFiles, actualFiles) {
  const expected = new Map(expectedFiles.map((entry) => [entry.path, entry]));
  const actual = new Map(actualFiles.map((entry) => [entry.path, entry]));
  const missing = [];
  const unexpected = [];
  const modified = [];

  for (const [filePath, expectedEntry] of expected) {
    const actualEntry = actual.get(filePath);
    if (!actualEntry) {
      missing.push(filePath);
    } else if (
      expectedEntry.size !== actualEntry.size
      || expectedEntry.sha256 !== actualEntry.sha256
    ) {
      modified.push(filePath);
    }
  }
  for (const filePath of actual.keys()) {
    if (!expected.has(filePath)) {
      unexpected.push(filePath);
    }
  }

  return {
    missing: sorted(missing),
    unexpected: sorted(unexpected),
    modified: sorted(modified),
  };
}

export async function createManifest(rootInput, outputInput) {
  const { root, files } = await scanRoot(rootInput);
  const output = await resolveManifestOutput(root, outputInput);
  await publishManifest(output, serializeManifest(files));
  return { fileCount: files.length };
}

export async function verifyManifest(rootInput, manifestInput) {
  const { root, files } = await scanRoot(rootInput);
  const manifestPath = await resolveManifestInput(root, manifestInput);
  const manifest = parseManifest(await readManifestFile(manifestPath));
  return compareFiles(manifest.files, files);
}
