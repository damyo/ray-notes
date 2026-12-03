import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { SearchResult } from "obsidian";

const source = ts.createSourceFile("main.ts",
  readFileSync(new URL("../src/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.ES2022, true);
const declaration = source.statements.find(statement => ts.isClassDeclaration(statement)
  && statement.name?.text === "NoteSwitcher") as ts.ClassDeclaration;
const method = declaration.members.find(member => ts.isMethodDeclaration(member)
  && member.name.getText(source) === "getSuggestions");
assert(method);
const script = ts.transpileModule(`class Subject extends Base { ${method.getText(source)} }; Subject`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText;

function setup() {
  // Obsidian owns matching and source offsets; the switcher must trust its results.
  const items: { searchText: string; hits: Record<string, SearchResult> }[] = [
    { searchText: "Café Αθήνα", hits: { cafe: { score: 2, matches: [[0, 4]] },
      "αθηνα": { score: 3, matches: [[5, 10]] } } },
    { searchText: "Café", hits: { cafe: { score: 1, matches: [[0, 4]] } } },
    { searchText: "ChatGPT 결제 내역", hits: { chatgpt: { score: 1, matches: [[0, 7]] },
      "결제": { score: 1, matches: [[8, 10]] }, "내역": { score: 1, matches: [[11, 13]] } } }
  ];
  const Subject = runInNewContext(script, {
    Base: class { getSuggestions() { return items; } },
    prepareSimpleSearch: (term: string) => (text: string): SearchResult | null => {
      const hits = items.find(item => item.searchText === text)!.hits;
      return hits[term] ?? null;
    }
  });
  const subject = new Subject();
  subject.items = items;
  return { subject, items };
}

test("Browse Notes accepts accent-insensitive API matches and preserves their source offsets", () => {
  const { subject, items } = setup();
  const results = subject.getSuggestions("  αθηνα   cafe  ");
  assert.equal(results.length, 1);
  assert.equal(results[0].item, items[0]);
  assert.equal(results[0].match.score, 5);
  assert.deepEqual(Array.from(results[0].match.matches, pair => Array.from(pair as number[])), [[0, 4], [5, 10]]);
});

test("Browse Notes still requires every query term, including mixed Korean and Latin searches", () => {
  const { subject, items } = setup();
  assert.equal(subject.getSuggestions("cafe").length, 2);
  assert.equal(subject.getSuggestions("cafe missing").length, 0);
  const results = subject.getSuggestions("chatgpt 결제 내역");
  assert.equal(results.length, 1);
  assert.equal(results[0].item, items[2]);
  assert.equal(subject.getSuggestions("chatgpt 결제 missing").length, 0);
});

test("empty Browse Notes queries retain the native ordering path", () => {
  const { subject, items } = setup();
  assert.equal(subject.getSuggestions("   "), items);
});
