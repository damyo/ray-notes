import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");

test("styles avoid !important and features the community review flags", () => {
  assert.doesNotMatch(declarations, /!important/);
  assert.doesNotMatch(declarations, /box-decoration-break/);
  assert.doesNotMatch(declarations, /text-decoration\s*:\s*[^;\s]+\s+[^;]*;/, "multi-value text-decoration shorthand");
});

test("inline editor geometry is outranked by paused animations that read the theme variables", () => {
  const content = declarations.match(/@keyframes ray-notes-content-bottom-space \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(content, /padding-bottom: var\(--ray-notes-content-bottom-space\)/);
  const quote = declarations.match(/@keyframes ray-notes-quote-indent \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(quote, /padding-inline-start: var\(--ray-notes-quote-padding\)/);
  assert.match(quote, /text-indent: var\(--ray-notes-quote-indent\)/);
  assert.match(declarations, /\.cm-content \{\n  animation: ray-notes-content-bottom-space [^;]* both paused;/);
  assert.match(declarations, /ray-notes-quote-depth\) \{[^}]*animation: ray-notes-quote-indent [^;]* both paused;/);
});

test("note deletion never uses native dialogs that pull macOS to another Space", () => {
  const code = main.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\.confirm\(|\balert\(|\.prompt\(/);
  assert.match(main, /class ConfirmDeleteModal extends Modal/);
});
