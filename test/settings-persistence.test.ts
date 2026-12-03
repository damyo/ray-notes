import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.createSourceFile("main.ts",
  readFileSync(new URL("../src/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.ES2022, true);
const declaration = source.statements.find(statement => ts.isClassDeclaration(statement)
  && statement.name?.text === "RayNotesPlugin") as ts.ClassDeclaration;
const names = ["saveSettings", "settingsBackupPath", "readStoredSettings", "captureBounds"];
const members = declaration.members.filter(member => (ts.isMethodDeclaration(member) || ts.isGetAccessor(member))
  && names.includes(member.name.getText(source))).map(member => member.getText(source));
assert.equal(members.length, names.length);
const script = ts.transpileModule(`class Subject { settingsSave = Promise.resolve(); settingsUnreadable = false;
  ${members.join("\n")} }; Subject;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function setup(loads: unknown[], backup?: string) {
  const files = new Map<string, string>();
  if (backup !== undefined) files.set("plugins/ray-notes/data.backup.json", backup);
  const saved: unknown[] = [];
  const notices: string[] = [];
  const Subject = runInNewContext(script, {
    normalizePath: (path: string) => path,
    window: { setTimeout: (resolve: () => void) => resolve() },
    Notice: class { constructor(message: string) { notices.push(message); } },
    MarkdownView: class {},
    structuredClone,
    JSON,
    console: { warn() {} }
  });
  const plugin = new Subject();
  Object.assign(plugin, {
    manifest: { dir: "plugins/ray-notes" },
    settings: { lastFile: "a.md", bounds: { x: 1, y: 2, width: 300, height: 400 } },
    app: { vault: { adapter: {
      exists: async (path: string) => files.has(path),
      read: async (path: string) => files.get(path) ?? "",
      write: async (path: string, data: string) => { files.set(path, data); }
    } } },
    loadData: async () => loads.length > 1 ? loads.shift() : loads[0],
    saveData: async (data: unknown) => { saved.push(data); },
    noteKey: (path: string) => path
  });
  return { plugin, files, saved, notices };
}

test("a missing data file is a fresh install, not a read failure", async () => {
  const { plugin, notices } = setup([null]);
  assert.equal(await plugin.readStoredSettings(), null);
  assert.equal(plugin.settingsUnreadable, false);
  assert.deepEqual(notices, []);
});

test("an emptied data file is retried while another instance finishes writing", async () => {
  const stored = { pinnedNotes: ["Pinned.md"] };
  const { plugin } = setup([undefined, undefined, stored]);
  assert.deepEqual(await plugin.readStoredSettings(), stored);
  assert.equal(plugin.settingsUnreadable, false);
});

test("an unreadable data file falls back to the last completed backup", async () => {
  const { plugin } = setup([undefined], JSON.stringify({ pinnedNotes: ["Pinned.md"] }));
  assert.deepEqual(await plugin.readStoredSettings(), { pinnedNotes: ["Pinned.md"] });
  assert.equal(plugin.settingsUnreadable, false);
});

test("unreadable settings without a backup are never overwritten by defaults", async () => {
  const { plugin, saved, notices } = setup([undefined]);
  assert.equal(await plugin.readStoredSettings(), null);
  assert.equal(plugin.settingsUnreadable, true);
  await plugin.saveSettings();
  assert.deepEqual(saved, []);
  assert.equal(notices.length, 1);
});

test("each completed save refreshes the backup after the primary write", async () => {
  const { plugin, files, saved } = setup([{}]);
  await plugin.saveSettings();
  assert.equal(saved.length, 1);
  assert.deepEqual(JSON.parse(files.get("plugins/ray-notes/data.backup.json")!), plugin.settings);
});

test("unloading with unchanged window state does not rewrite settings", () => {
  const { plugin, saved } = setup([{}]);
  const win = { screenX: 1, screenY: 2, outerWidth: 300, outerHeight: 400 };
  plugin.captureBounds({ primary: true, minimal: false, popout: { win }, leaf: { view: null } });
  assert.deepEqual(saved, []);
  win.screenX = 50;
  plugin.captureBounds({ primary: true, minimal: false, popout: { win }, leaf: { view: null } });
  return plugin.settingsSave.then(() => assert.equal(saved.length, 1));
});
