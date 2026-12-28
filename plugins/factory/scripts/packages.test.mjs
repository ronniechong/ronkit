import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const outside = code =>
  [...code.matchAll(/^\s*(?:import\s*|(?:import|export|\})[^"'\n]*\bfrom\s*)["']([^"'\n]+)["']/gm), ...code.matchAll(/\b(?:import|require)\(\s*["']([^"']+)["']/g)]
    .map(match => match[1])
    .filter(name => !/^(node:|\.\.?\/)/.test(name));

test("an outside package is noticed however it is loaded", () => {
  const code = [
    'import { test } from "node:test";',
    'import { a } from "./a.mjs";',
    'export const name = "not a package";',
    'import one from "one";',
    'import "two";',
    'import {\n  b\n} from "three";',
    'export { c } from "four";',
    'const d = await import("five");',
    'const e = require("six");'
  ].join("\n");
  assert.deepEqual(outside(code), ["one", "two", "three", "four", "five", "six"]);
});

test("the scripts use only what comes with Node", () => {
  const folder = new URL("./", import.meta.url);
  const scripts = readdirSync(folder, { recursive: true }).filter(name => name.endsWith(".mjs") && name !== "packages.test.mjs");
  for (const name of scripts) assert.deepEqual(outside(readFileSync(new URL(name, folder), "utf8")), [], name);
});
