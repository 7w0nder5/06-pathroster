import { PathRosterError } from "./errors.js";

const NUMBER_PATTERN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const MAX_DEPTH = 256;

class StrictJsonParser {
  constructor(source) {
    this.source = source;
    this.index = 0;
  }

  fail(code = "INVALID_MANIFEST_JSON") {
    throw new PathRosterError(
      code,
      `manifest is not valid JSON at offset ${this.index}`,
    );
  }

  skipWhitespace() {
    while (
      this.source[this.index] === " "
      || this.source[this.index] === "\t"
      || this.source[this.index] === "\r"
      || this.source[this.index] === "\n"
    ) {
      this.index += 1;
    }
  }

  parse() {
    if (typeof this.source !== "string") {
      throw new PathRosterError("INVALID_MANIFEST_JSON", "manifest must be text");
    }
    this.skipWhitespace();
    if (this.index === this.source.length) {
      this.fail();
    }
    const root = this.parseValue(0);
    this.skipWhitespace();
    if (this.index !== this.source.length) {
      this.fail();
    }
    return root;
  }

  parseValue(depth) {
    if (depth > MAX_DEPTH) {
      throw new PathRosterError(
        "MANIFEST_MAX_DEPTH",
        `manifest exceeds the maximum nesting depth of ${MAX_DEPTH}`,
      );
    }

    const character = this.source[this.index];
    if (character === "{") {
      return this.parseObject(depth);
    }
    if (character === "[") {
      return this.parseArray(depth);
    }
    if (character === '"') {
      return this.parseString();
    }
    if (character === "t") {
      return this.parseLiteral("true", "boolean", true);
    }
    if (character === "f") {
      return this.parseLiteral("false", "boolean", false);
    }
    if (character === "n") {
      return this.parseLiteral("null", "null", null);
    }
    if (character === "-" || (character >= "0" && character <= "9")) {
      return this.parseNumber();
    }
    this.fail();
  }

  parseLiteral(literal, type, value) {
    const start = this.index;
    if (!this.source.startsWith(literal, start)) {
      this.fail();
    }
    this.index += literal.length;
    return { type, value, start, end: this.index };
  }

  parseNumber() {
    const start = this.index;
    NUMBER_PATTERN.lastIndex = start;
    const match = NUMBER_PATTERN.exec(this.source);
    if (!match) {
      this.fail();
    }
    this.index = NUMBER_PATTERN.lastIndex;
    return {
      type: "number",
      raw: this.source.slice(start, this.index),
      start,
      end: this.index,
    };
  }

  parseString() {
    const start = this.index;
    this.index += 1;

    while (this.index < this.source.length) {
      const character = this.source[this.index];
      if (character === '"') {
        this.index += 1;
        const raw = this.source.slice(start, this.index);
        try {
          return {
            type: "string",
            value: JSON.parse(raw),
            start,
            end: this.index,
          };
        } catch {
          this.fail();
        }
      }

      if (character === "\\") {
        const escape = this.source[this.index + 1];
        if ('"\\/bfnrt'.includes(escape)) {
          this.index += 2;
          continue;
        }
        if (escape === "u") {
          const hex = this.source.slice(this.index + 2, this.index + 6);
          if (hex.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
            this.fail();
          }
          this.index += 6;
          continue;
        }
        this.fail();
      }

      if (character.charCodeAt(0) < 0x20) {
        this.fail();
      }
      this.index += 1;
    }
    this.fail();
  }

  parseObject(depth) {
    const start = this.index;
    const members = [];
    const byKey = new Map();
    this.index += 1;
    this.skipWhitespace();

    if (this.source[this.index] === "}") {
      this.index += 1;
      return { type: "object", members, byKey, start, end: this.index };
    }

    while (this.index < this.source.length) {
      if (this.source[this.index] !== '"') {
        this.fail();
      }
      const keyNode = this.parseString();
      if (byKey.has(keyNode.value)) {
        throw new PathRosterError(
          "DUPLICATE_MANIFEST_MEMBER",
          `manifest contains duplicate object member ${JSON.stringify(keyNode.value)}`,
        );
      }
      this.skipWhitespace();
      if (this.source[this.index] !== ":") {
        this.fail();
      }
      this.index += 1;
      this.skipWhitespace();
      const value = this.parseValue(depth + 1);
      const member = { key: keyNode.value, keyNode, value };
      members.push(member);
      byKey.set(member.key, member);
      this.skipWhitespace();

      if (this.source[this.index] === "}") {
        this.index += 1;
        return { type: "object", members, byKey, start, end: this.index };
      }
      if (this.source[this.index] !== ",") {
        this.fail();
      }
      this.index += 1;
      this.skipWhitespace();
    }
    this.fail();
  }

  parseArray(depth) {
    const start = this.index;
    const items = [];
    this.index += 1;
    this.skipWhitespace();

    if (this.source[this.index] === "]") {
      this.index += 1;
      return { type: "array", items, start, end: this.index };
    }

    while (this.index < this.source.length) {
      items.push(this.parseValue(depth + 1));
      this.skipWhitespace();
      if (this.source[this.index] === "]") {
        this.index += 1;
        return { type: "array", items, start, end: this.index };
      }
      if (this.source[this.index] !== ",") {
        this.fail();
      }
      this.index += 1;
      this.skipWhitespace();
    }
    this.fail();
  }
}

export function parseStrictJson(source) {
  return new StrictJsonParser(source).parse();
}
