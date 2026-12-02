export class PathRosterError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = "PathRosterError";
    this.code = code;
  }
}

export function quoted(value) {
  return JSON.stringify(String(value));
}

export function ioFailure(action, target, cause) {
  return new PathRosterError(
    "IO_ERROR",
    `${action} ${quoted(target)}`,
    { cause },
  );
}
