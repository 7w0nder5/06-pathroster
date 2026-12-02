#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createManifest, verifyManifest } from "./core.js";
import { PathRosterError } from "./errors.js";

export const HELP_TEXT = `Usage:
  pathroster create <root> --output <manifest.json>
  pathroster verify <root> --manifest <manifest.json>
  pathroster --help
  pathroster --version
`;

export const VERSION = "0.1.0";

function invocationError() {
  return new PathRosterError("INVALID_INVOCATION", "invalid invocation; run pathroster --help");
}

export function parseArguments(argv) {
  if (argv.length === 1 && argv[0] === "--help") {
    return { command: "help" };
  }
  if (argv.length === 1 && argv[0] === "--version") {
    return { command: "version" };
  }
  if (
    argv.length === 4
    && argv[0] === "create"
    && argv[2] === "--output"
    && argv[1].length > 0
    && argv[3].length > 0
  ) {
    return { command: "create", root: argv[1], output: argv[3] };
  }
  if (
    argv.length === 4
    && argv[0] === "verify"
    && argv[2] === "--manifest"
    && argv[1].length > 0
    && argv[3].length > 0
  ) {
    return { command: "verify", root: argv[1], manifest: argv[3] };
  }
  throw invocationError();
}

export async function run(argv, streams = process) {
  let parsed;
  try {
    parsed = parseArguments(argv);
    if (parsed.command === "help") {
      streams.stdout.write(HELP_TEXT);
      return 0;
    }
    if (parsed.command === "version") {
      streams.stdout.write(`${VERSION}\n`);
      return 0;
    }
    if (parsed.command === "create") {
      const result = await createManifest(parsed.root, parsed.output);
      streams.stdout.write(`${JSON.stringify(result)}\n`);
      return 0;
    }

    const result = await verifyManifest(parsed.root, parsed.manifest);
    streams.stdout.write(`${JSON.stringify(result)}\n`);
    return result.missing.length === 0
      && result.unexpected.length === 0
      && result.modified.length === 0
      ? 0
      : 1;
  } catch (error) {
    const message = error instanceof PathRosterError
      ? error.message
      : "unexpected failure";
    streams.stderr.write(`pathroster: ${message}\n`);
    return 2;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = await run(process.argv.slice(2));
}
