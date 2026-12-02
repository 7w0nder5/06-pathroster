# Security policy

## Supported release

Security fixes are applied to the current `0.1.x` release line.

## Reporting a vulnerability

Do not attach private manifests, repository paths, file contents, or logs to a public issue. If GitHub offers private vulnerability reporting for this repository, use that channel. If it is unavailable, open a public issue containing no sensitive data and request a private contact channel.

Include the PathRoster version, Node.js version, operating system, exact command shape with neutral placeholder paths, exit code, and the smallest synthetic reproduction that contains no private material.

## What PathRoster establishes

Given a trusted manifest, PathRoster compares its listed ordinary-file paths, sizes, and SHA-256 values with a fresh scan of the target root. A matching result establishes consistency with that manifest under those checks.

The trusted manifest must be pinned and distributed through an independent channel outside the scanned root. If the same party can modify both the tree and the manifest, that party can replace both with a new matching pair.

## What PathRoster does not establish

- It does not authenticate the manifest or prove authorship, provenance, review status, code safety, or the absence of malicious content.
- It does not inspect Git history, signatures, commits, permissions, owners, groups, timestamps, link targets, or repository semantics.
- A file hash can help test guesses about predictable or low-entropy content. Manifests expose relative paths, sizes, and hashes; diagnostics can expose relative or absolute paths. Treat both as potentially sensitive metadata.
- It is not a sandbox for a malicious filesystem or a party that can change directory contents concurrently. It fails when its scan observes node-type, size, or modification-state changes, but that check is not an operating-system isolation boundary.
- A successful scan is not an atomic snapshot of the complete tree. Individual file reads and directory listings are rechecked, but an entry can change after its final recheck.
- The common size ceiling is `16,777,216` bytes (16 MiB), not characters. Creation rejects oversized serialized UTF-8 content before creating a target or temporary file. Oversized input files are rejected by raw byte count before UTF-8 and JSON validation; an accepted manifest is then read into memory for parsing.

## Filesystem boundary

- The manifest must remain outside the root for creation and verification.
- Only ordinary files are hashed. Observed symbolic links, directory links, and special nodes are rejected; the scanner does not intentionally traverse them.
- The direct child of the root named exactly `.git` is the only excluded entry.
- Every filesystem name segment must round-trip through UTF-8 without loss, and names are not Unicode-normalized.
- File contents are streamed through fixed SHA-256. No file contents are placed in the manifest.
- Verification does not call operations that write, delete, or repair target nodes. Filesystem reads can still update access-time metadata, which PathRoster neither records nor verifies.
- An input manifest must be an ordinary file and not a symbolic link.
- Creation does not overwrite an existing output. It synchronizes a private same-directory temporary file, publishes it with a hard link, and has no replacement fallback when hard links are unavailable. Once the target link exists, publication is successful. PathRoster retries a failed temporary-link cleanup once; if both attempts fail, `create` still succeeds and leaves a hidden `.pathroster-*.tmp` link containing the complete manifest. A process or machine failure can also leave a temporary file; unless the target was published, that file may be incomplete. Treat every such file as sensitive metadata and remove it only after checking its exact path.

Version `0.1` has no signing, network access, ignore patterns, wildcards, cache, monitoring, automatic update, or manifest input/output through standard streams. Do not use a successful PathRoster result as the sole basis for executing or publishing untrusted files.
