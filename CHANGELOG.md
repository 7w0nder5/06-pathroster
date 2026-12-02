# Changelog

All notable changes to PathRoster are recorded in this file.

## 0.1.0 - 2026-12-02

- Added deterministic manifest creation for ordinary repository files using streaming SHA-256.
- Added read-only verification with sorted missing, unexpected, and modified path reports.
- Added strict fixed-schema manifest validation, a 16 MiB byte limit, and UTF-8 byte ordering without path normalization.
- Added rejection of links and special nodes, an external-manifest requirement, and a single fixed root-level `.git` exclusion.
- Added scan-time node, size, and modification-state rechecks.
- Added cross-platform tests, release checks, and English and Chinese documentation.
