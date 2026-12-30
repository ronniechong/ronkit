import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

// The .mjs files of the scripts and of the hooks, as [name, address]. The hooks folder may hold none.
const sources = skip => [["", "./"], ["hooks/", "../hooks/"]].flatMap(([label, path]) => {
  const folder = new URL(path, import.meta.url);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true }).filter(name => name.endsWith(".mjs") && !skip(name)).map(name => [`${label}${name}`, new URL(name, folder)]);
});

test("the scripts use only what comes with Node", () => {
  for (const [name, address] of sources(name => name === "packages.test.mjs")) assert.deepEqual(outside(readFileSync(address, "utf8")), [], name);
});
