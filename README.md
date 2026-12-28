# PathRoster · Check a directory after a transfer

Before sending a release folder, record the relative path, byte count and SHA-256 digest of each regular file. The recipient can then see which files went missing, appeared unexpectedly or changed in transit. Distribute the manifest through a trusted channel. It contains no signatures, permissions or timestamps.

[简体中文](README.zh-CN.md)

## Try it on this repository

With Node.js 20 or newer, run these commands from the repository root. The first writes a new manifest outside the scanned directory. The second checks the same files.

```sh
node ./src/cli.js create ./src --output ./src.pathroster.json
node ./src/cli.js verify ./src --manifest ./src.pathroster.json
```

An unchanged tree gives the following verification result. Choose a fresh output path if you repeat the creation step.

```json
{"missing":[],"unexpected":[],"modified":[]}
```

When installed from the repository, replace `node ./src/cli.js` with the `pathroster` executable. The CLI also provides `pathroster --help` and `pathroster --version`.

The complete command surface is:

```text
pathroster create <root> --output <manifest.json>
pathroster verify <root> --manifest <manifest.json>
pathroster --help
pathroster --version
```

## Detect a same-size edit

When a release renames an entire directory, both the old and new paths can fill the report. Verification walks the two sorted inventories once and appends differences in byte order. The comparison uses constant extra space beyond the input inventories and the report. Scanning still reads every file and stores the inventory.

In a scratch copy, replace one ASCII letter with another after recording the manifest. The byte count stays fixed. The digest changes and the path appears in `modified`. Keep the reference manifest outside the scanned tree.

Run `npm run demo` to execute this failure scenario safely in a temporary directory. It creates and verifies a one-file release, makes a same-size edit, requires verification to exit `1`, and prints the exact `modified` result. The test suite runs the same workflow.

[Scanner](src/scan.js) · [Manifest](src/manifest.js) · [Boundary tests](tests/boundaries.test.js)

## Manifest format

```json
{
  "schemaVersion": 1,
  "hashAlgorithm": "sha256",
  "files": [
    {
      "path": "empty.txt",
      "size": 0,
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    }
  ]
}
```

The only permitted top-level fields are `schemaVersion`, `hashAlgorithm`, and `files`. Their fixed version and algorithm values are the exact JSON number token `1` and the string `"sha256"`. The only permitted file-entry fields are `path`, `size`, and `sha256`:

- `path` is the original relative path with `/` separators and must round-trip through UTF-8 without loss. It is not case-folded or Unicode-normalized.
- `size` is a non-negative JavaScript safe integer written as an unsigned decimal integer token, without a fraction or exponent.
- `sha256` is exactly 64 lowercase hexadecimal characters.

Absolute paths, backslashes, NUL characters, empty path segments, `.` segments, `..` segments, duplicate paths, additional fields, and duplicate JSON object member names are rejected. Object member order does not change input semantics. The generator writes top-level and file-entry fields in the order shown above. The `files` array must be in strictly increasing UTF-8 byte order by `path`, equivalent to `Buffer.compare(Buffer.from(path, "utf8"))`; an unsorted manifest is rejected.

Generated manifests use two-space indentation, LF line endings, and one final LF.

The common size ceiling is `16,777,216` bytes (16 MiB), not a character count. `create` measures the serialized UTF-8 bytes and fails before creating a target or temporary file if they exceed the limit, so every successfully generated manifest can be read by `verify`. An oversized input file is rejected by its raw file byte count before UTF-8 and JSON validation.

## Tree rules

- Only ordinary directories are traversed and only ordinary files are hashed.
- Observed symbolic links, directory links, and special nodes are rejected rather than recorded; the scanner does not intentionally traverse them.
- The direct child of the root named exactly `.git` is the only fixed exclusion. No ignore file, pattern, or command-line exclusion changes the scan.
- Every filesystem name segment must round-trip through UTF-8 without loss. Names are preserved without Unicode normalization.
- SHA-256 is computed from file streams, with at most four ordinary files in one directory hashed at the same time. PathRoster waits for every file in the active batch, preserves path order, rechecks node type, size, and modification state, and fails if it observes a change.
- The manifest must be outside the scanned root for both `create` and `verify`.
- An input manifest must be an ordinary file, not a symbolic link. Creation never overwrites an existing output: it synchronizes a private same-directory temporary file and publishes it with a hard link. If that publication mechanism is unavailable, creation fails without a replacement fallback.
- Once the target hard link exists, publication is complete. If the first temporary-link cleanup attempt fails, PathRoster retries it once; if both attempts fail, `create` still reports success and leaves a hidden `.pathroster-*.tmp` link containing the complete manifest. A process or machine failure can also leave a temporary file; unless the target was published, that file may be incomplete.

During verification, PathRoster does not call operations that write, delete, or repair target nodes. Reading can still cause the filesystem to update access-time metadata; PathRoster neither records nor verifies that metadata.

## Exit codes and output

| Result | Exit code | Standard output |
| --- | ---: | --- |
| Creation succeeded | `0` | `{"fileCount":N}\n` |
| Verification matched | `0` | JSON result with three empty arrays |
| Verification found missing, unexpected, or modified paths | `1` | JSON result containing those paths |
| Help or version succeeded | `0` | Usage text or `0.1.0\n` |
| Invocation, I/O, manifest, path, node, or scan-change error | `2` | Empty |

Paths in the three verification arrays use the same UTF-8 byte ordering as manifest entries. Errors are written to standard error with the prefix `pathroster: ` and a trailing LF.

## Security boundary

PathRoster compares the raw bytes of ordinary files with a trusted external manifest. That comparison does not establish authorship, provenance, code safety, or the absence of malicious content. If one party can alter both the tree and its manifest, the altered pair can still verify successfully. Pin and distribute the trusted manifest through an independent channel outside the root.

The scan-time rechecks reduce accidental race ambiguity; they do not turn PathRoster into a sandbox for a malicious concurrent filesystem or make a successful scan an atomic tree snapshot. A result reflects entries when they were read and rechecked. Manifest input uses one bounded preallocated buffer and rejects identity, size, or timestamp changes observed during the read. Manifests and diagnostics can reveal paths, sizes, and content hashes. See [SECURITY.md](SECURITY.md) for the complete boundary and reporting guidance.

## Deliberately narrower than related tools

[go-mtree](https://github.com/vbatts/go-mtree) implements the broader mtree format and library surface, including selectable metadata keywords, multiple digests, extended attributes, and tar archive workflows. [DirGuard](https://github.com/wyn-cmd/dirguard) supports selectable hash algorithms, ignore rules, link and special-node records, metadata comparison, manifest diffing, and incremental updates.

PathRoster intentionally does not reproduce those surfaces. Version `0.1` is limited to ordinary-file bytes, fixed SHA-256, one JSON schema, one root-level `.git` exclusion, and full rescans. It has no signing, Git-history integration, permission or ownership records, timestamps in the manifest, link-target records, cache, monitoring, automatic update, or manifest input/output through standard streams.

## Development

```sh
npm test
npm run test:coverage:gate
npm run check
npm run test:package
npm pack --dry-run
```

The repository is licensed under the [MIT License](LICENSE). Release history is recorded in [CHANGELOG.md](CHANGELOG.md).


---

[Project index](https://github.com/7w0nder5)　·　[CI runs](https://github.com/7w0nder5/06-pathroster/actions)
