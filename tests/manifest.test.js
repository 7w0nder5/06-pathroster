import assert from "node:assert/strict";
import test from "node:test";
import { PathRosterError } from "../src/errors.js";
import { parseStrictJson } from "../src/json.js";
import { parseManifest, serializeManifest } from "../src/manifest.js";
import {
  compareManifestPaths,
  isInside,
  validateManifestPath,
} from "../src/paths.js";
import { sha256 } from "./helpers.js";

const EMPTY_SHA256 = sha256("");

function manifestSource(files = []) {
  return JSON.stringify({
    schemaVersion: 1,
    hashAlgorithm: "sha256",
    files,
  });
}

function entry(path = "empty.txt", overrides = {}) {
  return { path, size: 0, sha256: EMPTY_SHA256, ...overrides };
}

function assertPathRosterError(action, code, message) {
  assert.throws(action, (error) => {
    assert.equal(error instanceof PathRosterError, true);
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    return true;
  });
}

test("strict JSON preserves token information and decodes every JSON value type", () => {
  const root = parseStrictJson('{"values":[true,false,null,-1.25e+2,"a\\n\\u0062"]}');
  assert.equal(root.type, "object");
  const values = root.byKey.get("values").value.items;
  assert.deepEqual(values.map(({ type }) => type), [
    "boolean",
    "boolean",
    "null",
    "number",
    "string",
  ]);
  assert.equal(values[0].value, true);
  assert.equal(values[1].value, false);
  assert.equal(values[2].value, null);
  assert.equal(values[3].raw, "-1.25e+2");
  assert.equal(values[4].value, "a\nb");
});

test("strict JSON rejects malformed input with exact offsets", () => {
  for (const [source, offset] of [
    ["", 0],
    ["tru", 0],
    ['{"a" 1}', 5],
    ['{"a":"\\x"}', 6],
    ["[1,]", 3],
    ['{"a":1,}', 7],
    ["{}x", 2],
  ]) {
    assertPathRosterError(
      () => parseStrictJson(source),
      "INVALID_MANIFEST_JSON",
      `manifest is not valid JSON at offset ${offset}`,
    );
  }
});

test("strict JSON rejects duplicate members at every object depth", () => {
  assertPathRosterError(
    () => parseStrictJson('{"files":[],"files":[]}'),
    "DUPLICATE_MANIFEST_MEMBER",
    'manifest contains duplicate object member "files"',
  );
  assertPathRosterError(
    () => parseStrictJson('{"outer":{"path":"a","path":"b"}}'),
    "DUPLICATE_MANIFEST_MEMBER",
    'manifest contains duplicate object member "path"',
  );
});

test("strict JSON enforces its nesting limit", () => {
  const source = `${"[".repeat(258)}0${"]".repeat(258)}`;
  assertPathRosterError(
    () => parseStrictJson(source),
    "MANIFEST_MAX_DEPTH",
    "manifest exceeds the maximum nesting depth of 256",
  );
});

test("manifest serialization fixes field order, indentation, and final LF", () => {
  const files = [entry("empty.txt")];
  assert.equal(
    serializeManifest(files),
    `{
  "schemaVersion": 1,
  "hashAlgorithm": "sha256",
  "files": [
    {
      "path": "empty.txt",
      "size": 0,
      "sha256": "${EMPTY_SHA256}"
    }
  ]
}\n`,
  );
  assert.deepEqual(parseManifest(serializeManifest(files)), {
    schemaVersion: 1,
    hashAlgorithm: "sha256",
    files,
  });
});

test("manifest schema is exact", () => {
  const invalid = [
    ["[]", "manifest must be an object"],
    [
      '{"schemaVersion":1,"hashAlgorithm":"sha256","files":[],"extra":true}',
      "manifest must contain exactly schemaVersion, hashAlgorithm, files",
    ],
    [
      '{"schemaVersion":1.0,"hashAlgorithm":"sha256","files":[]}',
      "manifest schemaVersion must be 1",
    ],
    [
      '{"schemaVersion":1,"hashAlgorithm":"SHA256","files":[]}',
      'manifest hashAlgorithm must be "sha256"',
    ],
    [
      '{"schemaVersion":1,"hashAlgorithm":"sha256","files":{}}',
      "manifest files must be an array",
    ],
    [
      '{"schemaVersion":1,"hashAlgorithm":"sha256","files":[null]}',
      "manifest files[0] must be an object",
    ],
    [
      `{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":"empty.txt","size":0,"sha256":"${EMPTY_SHA256}","extra":0}]}`,
      "manifest files[0] must contain exactly path, size, sha256",
    ],
    [
      `{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":0,"size":0,"sha256":"${EMPTY_SHA256}"}]}`,
      "manifest files[0].path must be a string",
    ],
    [
      `{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":"empty.txt","size":-1,"sha256":"${EMPTY_SHA256}"}]}`,
      "manifest files[0].size must be a non-negative integer",
    ],
    [
      `{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":"empty.txt","size":9007199254740992,"sha256":"${EMPTY_SHA256}"}]}`,
      "manifest files[0].size must be a safe integer",
    ],
    [
      '{"schemaVersion":1,"hashAlgorithm":"sha256","files":[{"path":"empty.txt","size":0,"sha256":"ABC"}]}',
      "manifest files[0].sha256 must be 64 lowercase hexadecimal characters",
    ],
  ];

  for (const [source, message] of invalid) {
    assertPathRosterError(
      () => parseManifest(source),
      "INVALID_MANIFEST_SCHEMA",
      message,
    );
  }
});

test("manifest rejects duplicate and non-byte-sorted paths", () => {
  assertPathRosterError(
    () => parseManifest(manifestSource([entry("a"), entry("a")])),
    "DUPLICATE_MANIFEST_PATH",
    'manifest contains duplicate path "a"',
  );
  assertPathRosterError(
    () => parseManifest(manifestSource([entry("é"), entry("z")])),
    "UNSORTED_MANIFEST",
    "manifest files must be sorted by UTF-8 path bytes",
  );
});

test("manifest paths reject every forbidden shape", () => {
  const invalid = [
    ["", "manifest path must be a non-empty string"],
    [7, "manifest path must be a non-empty string"],
    ["\ud800", "manifest path must round-trip through UTF-8 without loss"],
    ["nul\0name", "manifest path must not contain NUL"],
    ["a\\b", "manifest path must use forward slashes"],
    ["/absolute", "manifest path must be relative"],
    ["C:/absolute", "manifest path must be relative"],
    ["a//b", "manifest path must not contain empty, dot, or dot-dot segments"],
    ["a/./b", "manifest path must not contain empty, dot, or dot-dot segments"],
    ["a/../b", "manifest path must not contain empty, dot, or dot-dot segments"],
    ["a/", "manifest path must not contain empty, dot, or dot-dot segments"],
  ];
  for (const [value, message] of invalid) {
    assertPathRosterError(
      () => validateManifestPath(value),
      "INVALID_MANIFEST_PATH",
      message,
    );
  }
  assert.equal(validateManifestPath("目录/文件.txt"), "目录/文件.txt");
});

test("path ordering compares UTF-8 bytes without normalization", () => {
  const values = ["é", "z", "e\u0301", "A"];
  assert.deepEqual(values.sort(compareManifestPaths), ["A", "e\u0301", "z", "é"]);
  assert.notEqual("é", "e\u0301");
});

test("ordering matches raw UTF-8 across scalar boundaries and shared prefixes", () => {
  const units = ["a", "\u007f", "\u0080", "\u07ff", "\u0800", "\ud7ff",
    "\ue000", "\uffff", "\u{10000}", "\u{10001}", "\u{10ffff}"];
  const paths = units.flatMap((prefix) =>
    [prefix, ...units.map((tail) => prefix + "/" + tail)]);
  for (const a of paths) {
    for (const b of paths) {
      const reference = Buffer.compare(Buffer.from(a), Buffer.from(b));
      assert.equal(Math.sign(compareManifestPaths(a, b)), reference);
    }
  }
});

test("inside-root checks use resolved platform paths", () => {
  const root = process.platform === "win32" ? "C:\\root" : "/root";
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(root, `${root}${process.platform === "win32" ? "\\" : "/"}child`), true);
  assert.equal(
    isInside(root, process.platform === "win32" ? "C:\\other" : "/other"),
    false,
  );
});
