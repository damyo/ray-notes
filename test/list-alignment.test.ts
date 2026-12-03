import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { Direction, type EditorView, type ViewUpdate } from "@codemirror/view";
import {
  editorDecorations, insertListLineBreak, insertNextListItem, ListContinuationAlignment, listAlignmentOffsets,
  rayNotesEditorDecorationsExtension
} from "../src/editor-extension.ts";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

function lineBreakEditor(doc: string, position = doc.length, options: {
  inNote?: boolean; composing?: boolean; code?: boolean; quote?: boolean; list?: boolean; suggestion?: boolean; readOnly?: boolean
} = {}) {
  const element = {
    nodeType: 1,
    closest: (selector: string) => selector === ".HyperMD-list-line"
      ? options.list !== false : !!options.code || !!options.quote
  };
  return {
    state: EditorState.create({ doc, selection: { anchor: position },
      extensions: [rayNotesEditorDecorationsExtension, EditorState.readOnly.of(!!options.readOnly)] }),
    dom: { ownerDocument: { body: { matches: () => options.inNote !== false },
      querySelectorAll: () => options.suggestion ? [{ getClientRects: () => [{}] }] : [] } },
    composing: !!options.composing,
    domAtPos: () => ({ node: element }),
    dispatch(spec: TransactionSpec) { this.state = this.state.update(spec).state; }
  };
}

test("Enter adds a sibling item from every continuation paragraph, preserving marker type and nesting", () => {
  for (const [marker, next] of [
    ["- ", "- "], ["+ ", "+ "], ["* ", "* "], ["9. ", "10. "], ["9) ", "10) "],
    ["- [ ] ", "- [ ] "], ["- [x] ", "- [ ] "], ["- [?] ", "- [ ] "]
  ]) {
    for (let depth = 0; depth < 5; depth++) {
      const nesting = "\t".repeat(depth);
      const indent = nesting + " ".repeat(marker.match(/^[-+*]|^\d+[.)]/)![0].length + 1);
      for (const paragraphs of [1, 2, 3]) {
        const doc = `${nesting}${marker}Parent` + (`\n${indent}Continuation\n`).repeat(paragraphs - 1) + `\n${indent}Last`;
        const fixture = lineBreakEditor(doc);
        assert.equal(insertNextListItem(fixture as unknown as EditorView), true);
        assert.equal(fixture.state.doc.toString(), `${doc}\n${nesting}${next}`);
        assert.equal(fixture.state.selection.main.from, fixture.state.doc.length);
      }
    }
  }
});

test("Enter promotes a blank continuation, exits the empty item, and stays outside the list", () => {
  const fixture = lineBreakEditor("- [ ] Parent\n  First\n\n  ");
  assert.equal(insertNextListItem(fixture as unknown as EditorView), true);
  assert.equal(fixture.state.doc.toString(), "- [ ] Parent\n  First\n\n- [ ] ");
  assert.equal(insertNextListItem(fixture as unknown as EditorView), true);
  assert.equal(fixture.state.doc.toString(), "- [ ] Parent\n  First\n\n");
  assert.equal(insertNextListItem(fixture as unknown as EditorView), false,
    "Enter on the resulting plain paragraph must not recreate a list item");
  const ordinaryItem = lineBreakEditor("- [ ] Parent");
  assert.equal(insertNextListItem(ordinaryItem as unknown as EditorView), false);
});

test("Enter exits empty bullet, numbered, and task items at every nesting level", () => {
  for (const marker of ["- ", "+ ", "* ", "1. ", "100) ", "- [ ] ", "- [x] ", "- [?] ", "- [ ]"]) {
    for (let depth = 0; depth < 5; depth++) {
      const doc = `- Parent\n${"\t".repeat(depth)}${marker}`;
      const fixture = lineBreakEditor(doc);
      assert.equal(insertNextListItem(fixture as unknown as EditorView), true);
      assert.equal(fixture.state.doc.toString(), "- Parent\n");
      assert.equal(fixture.state.selection.main.from, fixture.state.doc.length);
      const emptyLine = fixture.state.doc.line(2);
      const blankClasses: string[] = [];
      fixture.state.field(rayNotesEditorDecorationsExtension).between(emptyLine.from, emptyLine.from, (_from, _to, value) => {
        blankClasses.push(value.spec.attributes?.class ?? "");
        assert.equal(value.spec.attributes?.["data-ray-notes-list-content-from"], undefined,
          "the empty paragraph must stop participating in parent-item alignment before typing");
      });
      assert.deepEqual(blankClasses, ["ray-notes-blank-line"]);
      assert.equal(insertNextListItem(fixture as unknown as EditorView), false);
      const from = fixture.state.selection.main.from;
      fixture.dispatch({ changes: { from, insert: "Plain paragraph" }, selection: { anchor: from + 15 } });
      const last = fixture.state.doc.line(2);
      const classes: string[] = [];
      fixture.state.field(rayNotesEditorDecorationsExtension).between(last.from, last.from, (_from, _to, value) => {
        classes.push(value.spec.attributes?.class ?? "");
      });
      assert.equal(classes.some(name => name.includes("ray-notes-list-continuation")), false);
    }
  }
});

test("empty list exit does not intercept code, quotes, suggestions, composition, or non-list lines", () => {
  for (const options of [
    { code: true }, { quote: true }, { suggestion: true }, { composing: true },
    { readOnly: true }, { inNote: false }, { list: false }
  ]) {
    const fixture = lineBreakEditor("- [ ] ", undefined, options);
    assert.equal(insertNextListItem(fixture as unknown as EditorView), false);
    assert.equal(fixture.state.doc.toString(), "- [ ] ");
  }
});

test("Enter splits continuation text at the caret without losing the remaining text", () => {
  const doc = "- [ ] Parent\n  First\n\n  Last tail";
  const fixture = lineBreakEditor(doc, doc.indexOf("tail"));
  assert.equal(insertNextListItem(fixture as unknown as EditorView), true);
  assert.equal(fixture.state.doc.toString(), "- [ ] Parent\n  First\n\n  Last \n- [ ] tail");
});

test("Enter respects suggestions, read-only notes, composition, other windows, quotes, code, and selections", () => {
  for (const options of [
    { suggestion: true }, { readOnly: true }, { composing: true }, { inNote: false }, { code: true }, { quote: true }
  ]) {
    const fixture = lineBreakEditor("- [ ] Parent\n  Last", undefined, options);
    assert.equal(insertNextListItem(fixture as unknown as EditorView), false);
    assert.equal(fixture.state.doc.toString(), "- [ ] Parent\n  Last");
  }
  const fixture = lineBreakEditor("- [ ] Parent\n  Last");
  fixture.state = fixture.state.update({ selection: { anchor: 15, head: 19 } }).state;
  assert.equal(insertNextListItem(fixture as unknown as EditorView), false);
});

test("completion follows all continuation paragraphs and updates immediately when checked or unchecked", () => {
  let state = EditorState.create({
    doc: "- [ ] Parent\n  First\n\n  Second\n\n  Third\n- [ ] Other\n  Other paragraph",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  const completedLines = () => {
    const lines: number[] = [];
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      if (String(value.spec.attributes?.class).includes("ray-notes-task-completed")) lines.push(state.doc.lineAt(from).number);
    });
    return lines;
  };
  for (const status of ["x", "X", " ", "/", "-", "?", "x", " "]) {
    state = state.update({ changes: { from: 3, to: 4, insert: status } }).state;
    assert.deepEqual(completedLines(), /x/i.test(status) ? [2, 4, 6] : []);
  }
});

test("repeated Shift+Enter keeps paragraphs in the same list without checkbox-width indentation", () => {
  for (const prefix of ["- ", "+ ", "* ", "1. ", "100. ", "1) ", "- [ ] ", "- [?] "]) {
    for (let depth = 0; depth < 5; depth++) {
      const nesting = "\t".repeat(depth);
      const fixture = lineBreakEditor(`${nesting}${prefix}First paragraph`);
      const indent = nesting + " ".repeat(prefix.match(/^[-+*]|^\d+[.)]/)![0].length + 1);
      for (let count = 0; count < 3; count++) {
        assert.equal(insertListLineBreak(fixture as unknown as EditorView), true);
        assert.equal(fixture.state.doc.line(fixture.state.doc.lines).text, indent);
      }
      const from = fixture.state.selection.main.from;
      fixture.dispatch({ changes: { from, insert: "Next paragraph" }, selection: { anchor: from + 14 } });
      const last = fixture.state.doc.line(fixture.state.doc.lines);
      assert.equal(last.text, `${indent}Next paragraph`);
      let parent = "";
      fixture.state.field(rayNotesEditorDecorationsExtension).between(last.from, last.from, (_from, _to, value) => {
        parent = value.spec.attributes?.["data-ray-notes-list-content-from"] ?? parent;
      });
      assert.equal(Number(parent), nesting.length + prefix.length);
    }
  }
});

test("a blank continuation inserted by native Obsidian can start a correctly indented paragraph", () => {
  const fixture = lineBreakEditor("- [ ] First\n      ");
  assert.equal(insertListLineBreak(fixture as unknown as EditorView), true);
  assert.equal(fixture.state.doc.toString(), "- [ ] First\n      \n  ");
});

test("Shift+Enter splits text at the caret without consuming characters", () => {
  const fixture = lineBreakEditor("- [ ] First second", 11);
  assert.equal(insertListLineBreak(fixture as unknown as EditorView), true);
  assert.equal(fixture.state.doc.toString(), "- [ ] First\n   second");
  assert.equal(fixture.state.selection.main.from, 14);
});

test("list line breaks leave composition, selections, code, quotes, and other windows to Obsidian", () => {
  for (const options of [{ inNote: false }, { composing: true }, { code: true }, { quote: true }, { list: false }]) {
    const fixture = lineBreakEditor("- [ ] First", undefined, options);
    assert.equal(insertListLineBreak(fixture as unknown as EditorView), false);
    assert.equal(fixture.state.doc.toString(), "- [ ] First");
  }
  const fixture = lineBreakEditor("- [ ] First");
  fixture.state = fixture.state.update({ selection: { anchor: 6, head: 11 } }).state;
  assert.equal(insertListLineBreak(fixture as unknown as EditorView), false);
});

test("paragraphs survive blank lines, while fences, indented code, and dedented text are not aligned as list continuations", () => {
  const doc = "- [ ] First\n\n  Second\n\n      Intentional code\n      More code\n\n  Third\n  ```md\n  - code list\n  ```\n  Fourth\nOutside\n  Detached";
  const state = EditorState.create({ doc });
  const lines: number[] = [];
  editorDecorations(state).between(0, state.doc.length, (from, _to, value) => {
    if (value.spec.attributes?.["data-ray-notes-list-content-from"] !== undefined) lines.push(state.doc.lineAt(from).number);
  });
  assert.deepEqual(lines, [3, 8, 12]);
  const code = lineBreakEditor("- [ ] First\n\n      Intentional code");
  assert.equal(insertListLineBreak(code as unknown as EditorView), false);
});

test("unindented blank paragraphs keep normal caret alignment while indented list paragraphs retain their owner", () => {
  const doc = "- [x] Task\n  Continued\n  \n\n  Another paragraph\n\n\n\n";
  const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
  const continuations: number[] = [];
  const plainBlanks: number[] = [];
  state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
    const attributes = value.spec.attributes;
    const number = state.doc.lineAt(from).number;
    if (attributes?.["data-ray-notes-list-content-from"] !== undefined) continuations.push(number);
    if (attributes?.class === "ray-notes-blank-line") plainBlanks.push(number);
  });
  assert.deepEqual(continuations, [2, 3, 5]);
  assert.deepEqual(plainBlanks, [4, 6, 7, 8, 9]);
});

// Exercise the real read/write measurement phases without opening a browser.
function layoutDocument(active = true) {
  let finishFonts!: () => void;
  const ready = new Promise<void>(resolve => { finishFonts = resolve; });
  const events = new Map<string, Set<() => void>>();
  const fontEvents = new Map<string, Set<() => void>>();
  const observers: Observer[] = [];
  function add(target: typeof events, name: string, callback: () => void) {
    if (!target.has(name)) target.set(name, new Set());
    target.get(name)!.add(callback);
  }
  class Observer {
    disconnected = false;
    targets: unknown[] = [];
    readonly notify: (records: MutationRecord[]) => void;
    constructor(notify: (records: MutationRecord[]) => void) {
      this.notify = notify;
      observers.push(this);
    }
    observe(target: unknown) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  }
  const doc = {
    body: {
      className: active ? "ray-notes-window ray-notes-raycast-style" : "",
      matches() { return this.className.includes("ray-notes-raycast-style"); }
    },
    defaultView: { MutationObserver: Observer },
    addEventListener(name: string, callback: () => void) { add(events, name, callback); },
    removeEventListener(name: string, callback: () => void) { events.get(name)?.delete(callback); },
    fonts: {
      ready,
      addEventListener(name: string, callback: () => void) { add(fontEvents, name, callback); },
      removeEventListener(name: string, callback: () => void) { fontEvents.get(name)?.delete(callback); }
    }
  };
  return { doc, events, fontEvents, observers, finishFonts,
    mutate(records: Array<Partial<MutationRecord>>) { observers.at(-1)!.notify(records as MutationRecord[]); },
    activate() {
      const oldValue = doc.body.className;
      doc.body.className = "ray-notes-window ray-notes-raycast-style";
      this.mutate([{ target: doc.body as unknown as Node, type: "attributes", attributeName: "class", oldValue }]);
    }
  };
}

function setup(prefix = "- [ ] ", options: { rtl?: boolean; scale?: number; active?: boolean } = {}) {
  const lifecycle = layoutDocument(options.active ?? true);
  const state = EditorState.create({
    doc: `${prefix}Parent\n${" ".repeat(prefix.replace(/\t/g, "    ").length)}Continuation`,
    extensions: [listAlignmentOffsets]
  });
  const properties = new Map<string, string>();
  const style = {
    paddingInlineStart: "37px", textIndent: "-37px",
    writes: 0,
    getPropertyValue(name: string) { return properties.get(name) ?? ""; },
    setProperty(name: string, value: string) { properties.set(name, value); this.writes++; },
    removeProperty(name: string) { properties.delete(name); }
  };
  let contentFrom = "";
  editorDecorations(state).between(0, state.doc.length, (_from, _to, value) => {
    contentFrom = value.spec.attributes?.["data-ray-notes-list-content-from"] ?? contentFrom;
  });
  const parent = {
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 100, right: 500 })
  };
  const continuation = {
    classList: { contains: (name: string): boolean => name === "ray-notes-list-continuation" },
    dataset: { rayNotesListContentFrom: contentFrom }, style,
    getBoundingClientRect: () => {
      const shift = parseFloat(properties.get("--ray-notes-list-continuation-offset") ?? "0") * (options.scale ?? 1);
      return options.rtl ? { left: 100, right: 500 - shift } : { left: 100 + shift, right: 500 };
    }
  };
  let lines: unknown[] = [parent, continuation];
  let inset = 23.75;
  let continuationInset = 37;
  let pending: { read(): unknown; write(result: unknown): void };
  let requests = 0;
  const view = {
    state, scaleX: options.scale ?? 1, defaultCharacterWidth: 7,
    dom: { ownerDocument: lifecycle.doc },
    contentDOM: { querySelectorAll: () => lines },
    requestMeasure(request: typeof pending) { pending = request; requests++; },
    dispatch(spec: TransactionSpec) {
      this.state = this.state.update(spec).state;
      properties.clear();
      const offset = this.state.field(listAlignmentOffsets).get(this.state.doc.line(2).from);
      if (offset !== undefined) properties.set("--ray-notes-list-continuation-offset", `${offset}px`);
      style.writes++;
    },
    posAtDOM(element: unknown) { return element === parent ? 0 : state.doc.line(2).from; },
    coordsAtPos(pos: number) {
      const isParent = pos === prefix.length;
      if (!isParent) assert.equal(pos, state.doc.line(2).from + prefix.replace(/\t/g, "    ").length);
      const bounds = isParent ? parent.getBoundingClientRect() : continuation.getBoundingClientRect();
      const offset = (isParent ? inset : continuationInset) * this.scaleX;
      return options.rtl
        ? { left: bounds.right - offset, right: bounds.right - offset }
        : { left: bounds.left + offset, right: bounds.left + offset };
    },
    textDirectionAt: () => options.rtl ? Direction.RTL : Direction.LTR
  };
  const alignment = new ListContinuationAlignment(view as unknown as EditorView);
  return {
    state, alignment, view, parent, continuation, properties, style, lifecycle,
    requests: () => requests,
    setInset(value: number) { inset = value; },
    setContinuationInset(value: number) { continuationInset = value; },
    hideParent() { lines = [continuation]; },
    async flush() { pending.write(pending.read()); await Promise.resolve(); },
    update(flags: Partial<ViewUpdate>) {
      alignment.update({ docChanged: false, viewportChanged: false, geometryChanged: false, ...flags } as ViewUpdate);
    }
  };
}

test("restored unfocused notes align when Ray Notes appearance arrives after the first measurement", async () => {
  const fixture = setup("- [ ] ", { active: false });
  await fixture.flush();
  assert.equal(fixture.properties.size, 0);
  fixture.lifecycle.activate();
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-13.25px");
});

test("native indentation arriving after initial rendering is measured without a click or editor update", async () => {
  const fixture = setup();
  await fixture.flush();
  fixture.setContinuationInset(60);
  fixture.lifecycle.mutate([{
    type: "attributes", attributeName: "style", oldValue: "padding-inline-start: 37px;",
    target: { getAttribute: () => "padding-inline-start: 60px;" } as unknown as Node
  }]);
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-36.25px");
});

test("late stylesheets and fonts refresh the alignment without focus", async () => {
  const fixture = setup();
  await fixture.flush();
  fixture.setInset(30);
  fixture.lifecycle.events.get("load")!.forEach(callback => callback());
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-7px");
  fixture.setInset(32);
  fixture.lifecycle.finishFonts();
  await Promise.resolve();
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-5px");
  fixture.setInset(34);
  fixture.lifecycle.fontEvents.get("loadingdone")!.forEach(callback => callback());
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-3px");
});

test("ignores its own offsets and unrelated window chrome changes to avoid measurement loops", async () => {
  const fixture = setup();
  await fixture.flush();
  const requests = fixture.requests();
  fixture.lifecycle.mutate([{
    type: "attributes", attributeName: "style", oldValue: "padding-left: 20px;",
    target: { getAttribute: () => "padding-left: 20px; --ray-notes-list-continuation-offset: -13.25px;" } as unknown as Node
  }]);
  const oldValue = fixture.lifecycle.doc.body.className;
  fixture.lifecycle.doc.body.className += " ray-notes-controls-visible";
  fixture.lifecycle.mutate([{
    type: "attributes", attributeName: "class", oldValue,
    target: fixture.lifecycle.doc.body as unknown as Node
  }]);
  assert.equal(fixture.requests(), requests);
});

test("does not cache hidden zero-width geometry and aligns when the note becomes visible", async () => {
  const fixture = setup();
  const bounds = fixture.parent.getBoundingClientRect;
  fixture.parent.getBoundingClientRect = () => ({ left: 100, right: 100 });
  await fixture.flush();
  assert.equal(fixture.properties.size, 0);
  fixture.parent.getBoundingClientRect = bounds;
  fixture.lifecycle.mutate([{ type: "childList", target: fixture.view.contentDOM as unknown as Node }]);
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-13.25px");
});

test("moving an editor to a popout rebinds its layout listeners and closing it releases them", async () => {
  const fixture = setup();
  const oldObserver = fixture.lifecycle.observers[0];
  const popout = layoutDocument();
  fixture.view.dom.ownerDocument = popout.doc;
  fixture.update({});
  await fixture.flush();
  assert.equal(oldObserver.disconnected, true);
  assert.equal(fixture.lifecycle.events.get("load")!.size, 0);
  assert.equal(fixture.lifecycle.fontEvents.get("loadingdone")!.size, 0);
  assert.deepEqual(popout.observers[0].targets, [popout.doc.body, fixture.view.contentDOM]);
  fixture.alignment.destroy();
  const requests = fixture.requests();
  assert.equal(popout.observers[0].disconnected, true);
  assert.equal(popout.events.get("load")!.size, 0);
  assert.equal(popout.fontEvents.get("loadingdone")!.size, 0);
  popout.finishFonts();
  await Promise.resolve();
  assert.equal(fixture.requests(), requests);
});

test("aligns whole continuation lines to measured text edges for each marker and five list levels", async () => {
  for (const marker of ["- ", "1. ", "100. ", "- [ ] ", "- [x] ", "- [?] "]) {
    for (let level = 0; level < 5; level++) {
      const fixture = setup(`${"\t".repeat(level)}${marker}`);
      const expected = 23.75 + level * 14;
      fixture.setInset(expected);
      await fixture.flush();
      assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), `${expected - 37}px`);
      assert.equal(fixture.style.paddingInlineStart, "37px", "native inline measurements must not be replaced");
      assert.equal(fixture.style.textIndent, "-37px");
      assert.equal(fixture.state.doc.toString().endsWith("Continuation"), true);
    }
  }
});

test("accounts for transformed and right-to-left editors", async () => {
  const fixture = setup("1. ", { rtl: true, scale: 2 });
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-13.25px");
});

test("recalculates measured widths when typography changes", async () => {
  const fixture = setup();
  await fixture.flush();
  fixture.view.defaultCharacterWidth = 10;
  fixture.setInset(32.5);
  fixture.update({ geometryChanged: true });
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-4.5px");
});

test("retains the measured parent when it scrolls outside the rendered viewport", async () => {
  const fixture = setup();
  await fixture.flush();
  fixture.hideParent();
  fixture.update({ viewportChanged: true });
  await fixture.flush();
  assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-13.25px");
});

test("does not reuse a stale parent's width after an edit", async () => {
  const fixture = setup();
  await fixture.flush();
  fixture.hideParent();
  fixture.update({ docChanged: true });
  await fixture.flush();
  assert.equal(fixture.properties.has("--ray-notes-list-continuation-offset"), false);
});

test("leaves list items, blockquotes, and ordinary Obsidian editors untouched", async () => {
  const fixture = setup();
  fixture.continuation.classList.contains = name => name === "ray-notes-list-continuation" || name === "ray-notes-quote-depth";
  await fixture.flush();
  assert.equal(fixture.properties.size, 0);
  const ordinary = setup("- ", { active: false });
  await ordinary.flush();
  assert.equal(ordinary.properties.size, 0);
  assert.equal(ordinary.style.paddingInlineStart, "37px");
});

test("does not accumulate line movement on repeated measurements", async () => {
  const fixture = setup();
  await fixture.flush();
  for (let index = 0; index < 3; index++) {
    fixture.update({ geometryChanged: true });
    await fixture.flush();
    assert.equal(fixture.properties.get("--ray-notes-list-continuation-offset"), "-13.25px");
  }
  assert.equal(fixture.style.writes, 1, "unchanged measurements must not cause DOM writes");
});

test("keeps measured offsets in editor state through selection redraws and clears them after source edits", async () => {
  const fixture = setup();
  await fixture.flush();
  const from = fixture.view.state.doc.line(2).from;
  const selected = fixture.view.state.update({ selection: { anchor: from } }).state;
  assert.equal(selected.field(listAlignmentOffsets).get(from), -13.25);
  const edited = selected.update({ changes: { from: 0, insert: "New line\n" } }).state;
  assert.equal(edited.field(listAlignmentOffsets).size, 0);
});

test("alignment CSS leaves native padding and text-indent untouched without important overrides", () => {
  const start = css.indexOf(".cm-line.ray-notes-list-continuation:not(.ray-notes-quote-depth) {");
  assert.notEqual(start, -1);
  const rule = css.slice(start, css.indexOf("}", start));
  assert.doesNotMatch(rule, /!important|padding-inline-start|text-indent\s*:/);
  assert.match(rule, /inset-inline-start: calc\(/);
  assert.match(rule, /width: calc\(/);
});

test("defers editor transactions until after the measurement cycle and ignores destroyed views", async () => {
  const fixture = setup();
  const pending = fixture.flush();
  assert.equal(fixture.style.writes, 0, "dispatching during measurement throws in the real editor");
  await pending;
  assert.equal(fixture.style.writes, 1);
  fixture.setInset(40);
  fixture.update({ geometryChanged: true });
  const destroyed = fixture.flush();
  fixture.alignment.destroy();
  await destroyed;
  assert.equal(fixture.style.writes, 1);
});

test("does not apply a queued measurement to a newer document", async () => {
  const fixture = setup();
  const pending = fixture.flush();
  fixture.view.state = fixture.view.state.update({ changes: { from: 0, insert: "Title\n" } }).state;
  await pending;
  assert.equal(fixture.style.writes, 0);
});
