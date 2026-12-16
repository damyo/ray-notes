import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import {
  advancePosition,
  calloutHeaderLine,
  codeFenceOpeningLine,
  extraBlankLineGaps,
  headingEdit,
  imeFocusDelay,
  isImeInteractionPending,
  linePrefixEdit,
  restoreUnexpectedTaskPrefix,
  toggleWrapEdit
} from "../src/editor.ts";
import { plainNotePreview, safeFileName, titleFromFirstLine, titleFromLines, fileNameFollowsTitle } from "../src/title.ts";
import {
  anchoredWindowBounds,
  draggedWindowBounds,
  forEachConcurrent,
  formatOpenedAt,
  normalizeCustomFontSize,
  chromePointerInside,
  pointInsideBounds,
  trafficLightPosition,
  relativeNotePath,
  shortcutAccelerator,
  shouldHideWindowOnEscape,
  sortNotePaths,
  usesNewWindowModifier
} from "../src/window.ts";
import { editorDecorations, imageWithText, rayNotesEditorDecorationsExtension } from "../src/editor-extension.ts";

test("keeps a valid custom font size and falls back to 14px", () => {
  assert.equal(normalizeCustomFontSize(18), 18);
  assert.equal(normalizeCustomFontSize(7), 14);
  assert.equal(normalizeCustomFontSize("invalid"), 14);
});

test("derives a plain title from formatted first lines", () => {
  assert.equal(titleFromFirstLine("# **Ray Notes**"), "Ray Notes");
  assert.equal(titleFromFirstLine("> [[Notes/Ray|Ray Notes]]"), "Ray Notes");
  assert.equal(titleFromFirstLine(""), "Untitled");
  assert.equal(safeFileName('Ray / Notes: "Draft"'), "Ray Notes Draft");
});

test("uses callout content instead of callout metadata as the title", () => {
  assert.equal(titleFromLines([">[!tip]", ">sdfsd", ""]), "sdfsd");
  assert.equal(titleFromLines(["", "# Notes"]), "Notes");
});

test("ignores frontmatter and fenced code when deriving a title", () => {
  assert.equal(titleFromLines(["---", "tags: [test]", "---", "# **Visible title**"]), "Visible title");
  assert.equal(titleFromLines(["```ts", "const hidden = true", "```", "[Visible](https://example.com)"]), "Visible");
});

test("falls back to the first meaningful code line for code-only notes", () => {
  const note = "```html\n<!-- header.html -->\n<!-- 상품검색 화면 —>\n<div class=\"search-form\">\n```";
  assert.equal(titleFromLines(note.split("\n")), "<!-- header.html -->");
  assert.deepEqual(plainNotePreview(note), {
    title: "<!-- header.html -->",
    body: '<!-- 상품검색 화면 —> <div class="search-form">'
  });
});

test("ignores image embeds when deriving the note title", () => {
  assert.equal(titleFromLines(["![[Pasted image 20260902.png]]", "", "Actual title"]), "Actual title");
  assert.equal(titleFromLines(["![diagram](assets/diagram.png)"]), "Untitled");
  assert.equal(titleFromFirstLine("![[Pasted image.png]] Caption"), "Caption");
});

test("a file name tracks the title only when it already matches it", () => {
  assert.equal(fileNameFollowsTitle("Meeting notes", "Meeting notes"), true);
  assert.equal(fileNameFollowsTitle("Meeting notes 2", "Meeting notes"), true);
  assert.equal(fileNameFollowsTitle("Q3 plan", "Q3 plan: draft"), false, "unsafe characters are dropped first");
  assert.equal(fileNameFollowsTitle("Q3 plan draft", "Q3 plan: draft"), true);
  assert.equal(fileNameFollowsTitle("2024-01-05", "Weekly review"), false, "a note moved in keeps its own name");
  assert.equal(fileNameFollowsTitle("Meeting notes v2", "Meeting notes"), false);
});

test("builds a plain compact preview without Markdown markers", () => {
  assert.deepEqual(plainNotePreview("# **Title**\n\n- [ ] First line\n> [Second](https://example.com)"), {
    title: "Title",
    body: "First line Second"
  });
});

test("advances editor positions through inline and multiline wrappers", () => {
  assert.deepEqual(advancePosition({ line: 2, ch: 4 }, "**"), { line: 2, ch: 6 });
  assert.deepEqual(advancePosition({ line: 2, ch: 4 }, "a\nbc"), { line: 3, ch: 2 });
});

test("toggles matching wrappers instead of nesting them", () => {
  assert.deepEqual(toggleWrapEdit("Text", 0, 4, "**"), {
    from: 0, to: 4, text: "**Text**", selectionFrom: 2, selectionTo: 6
  });
  assert.deepEqual(toggleWrapEdit("**Text**", 2, 6, "**"), {
    from: 0, to: 8, text: "Text", selectionFrom: 0, selectionTo: 4
  });
  assert.deepEqual(toggleWrapEdit("``", 1, 1, "`"), {
    from: 0, to: 2, text: "", selectionFrom: 0, selectionTo: 0
  });
});

test("decorates list continuation lines without touching list item lines", () => {
  const state = EditorState.create({
    doc: "- bullet\n  continuation\n  - nested\n    nested continuation\n9. ordered\n   ordered continuation\n  1. nested ordered\n      nested ordered continuation\n- [ ] task\n      task continuation\n\t- [ ] nested task\n\t      nested task continuation\nplain",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  const decorations = state.field(rayNotesEditorDecorationsExtension);
  const decoratedLines: number[] = [];
  decorations.between(0, state.doc.length, (from, _to, value) => {
    decoratedLines.push(state.doc.lineAt(from).number);
    assert.equal(value.spec.attributes?.class, "ray-notes-list-continuation");
    assert.equal(value.spec.attributes?.style, undefined,
      "Obsidian must retain ownership of measured list indentation");
  });
  assert.deepEqual(decoratedLines, [2, 4, 6, 8, 10, 12]);
});

test("records blockquote depth on the complete quote line", () => {
  const state = EditorState.create({
    doc: "> first\n>> second\n  > indented\n    > deeper",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  const depths: string[] = [];
  state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (_from, _to, value) => {
    const style = value.spec.attributes?.style;
    if (typeof style === "string" && style.includes("quote-depth")) {
      depths.push(style.replace(/--ray-notes-quote-list-indent: [^;]+; /, ""));
    }
  });
  assert.deepEqual(depths, [
    "--ray-notes-quote-depth: 1; --ray-notes-quote-offset: 0px; --ray-notes-quote-active-offset: 0px; --ray-notes-quote-marker-offset: 0px; --ray-notes-quote-whitespace-offset: 3.5px; --ray-notes-quote-hidden-offset: -3.5px; --ray-notes-quote-leading-offset: -0px; --ray-notes-quote-list-active-offset: -0px",
    "--ray-notes-quote-depth: 2; --ray-notes-quote-offset: 14.5px; --ray-notes-quote-active-offset: 0px; --ray-notes-quote-marker-offset: 9px; --ray-notes-quote-whitespace-offset: 3.5px; --ray-notes-quote-hidden-offset: -12.5px; --ray-notes-quote-leading-offset: -0px; --ray-notes-quote-list-active-offset: -0px",
    "--ray-notes-quote-depth: 1; --ray-notes-quote-offset: 0px; --ray-notes-quote-active-offset: 0px; --ray-notes-quote-marker-offset: 0px; --ray-notes-quote-whitespace-offset: 10.5px; --ray-notes-quote-hidden-offset: -10.5px; --ray-notes-quote-leading-offset: -7px; --ray-notes-quote-list-active-offset: -0px",
    "--ray-notes-quote-depth: 1; --ray-notes-quote-offset: 0px; --ray-notes-quote-active-offset: 0px; --ray-notes-quote-marker-offset: 0px; --ray-notes-quote-whitespace-offset: 17.5px; --ray-notes-quote-hidden-offset: -17.5px; --ray-notes-quote-leading-offset: -14px; --ray-notes-quote-list-active-offset: -0px"
  ]);

  const afterList = EditorState.create({
    doc: "- item\n> quote",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  let className = "";
  afterList.field(rayNotesEditorDecorationsExtension).between(0, afterList.doc.length, (from, _to, value) => {
    if (afterList.doc.lineAt(from).number === 2 && value.spec.attributes?.class) {
      className = value.spec.attributes.class;
    }
  });
  assert.equal(className.includes("ray-notes-quote-after-list"), true);
});

test("a quote after blank lines below a list starts outside the list", () => {
  const quoteClass = (doc: string): string => {
    const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
    const last = state.doc.lines;
    let className = "";
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      const name = value.spec.attributes?.class;
      if (state.doc.lineAt(from).number === last && typeof name === "string" && name.includes("quote-depth")) {
        className = name;
      }
    });
    return className;
  };
  assert.equal(quoteClass("- [x] done\n    - [ ] a\n\n\n> quote").includes("ray-notes-quote-after-list"), false);
  assert.equal(quoteClass("- item\n\n> quote").includes("ray-notes-quote-after-list"), false);
  assert.equal(quoteClass("- item\n\n  > quote").includes("ray-notes-quote-after-list"), true);
  assert.equal(quoteClass("- item\n> quote").includes("ray-notes-quote-after-list"), true);
});

test("headings keep more space above than below in the editor", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.cm-line\.HyperMD-header \{\n  padding-top: var\(--ray-heading-spacing-before\);\n  padding-bottom: var\(--ray-heading-spacing-after\);/);
  assert.match(css, /\.HyperMD-header \+ \.cm-line:not\(\.HyperMD-header\) \{\n  --p-spacing-empty: 0px;/);
  assert.match(css, /\.HyperMD-header \+ \.cm-line\.HyperMD-list-line \{\n  padding-top: var\(--ray-list-item-spacing\);/);
  assert.match(css, /\.HyperMD-header\.ray-notes-heading-before-blank \{\n  padding-bottom: 0;/);
  assert.match(css, /\.HyperMD-header \+ \.cm-line\.ray-notes-blank-line \{\n  line-height: calc\(var\(--ray-notes-blank-heading-size\) \* var\(--ray-heading-spacing-after-ratio\)\);/);
  assert.match(css, /--ray-heading-spacing-after: calc\(var\(--ray-heading-spacing-after-ratio\) \* 1em\);/);
  for (let level = 1; level <= 6; level += 1) {
    assert.match(css, new RegExp(`\\.HyperMD-header-${level} \\+ \\.cm-line\\.ray-notes-blank-line \\{\\n  --ray-notes-blank-heading-size: var\\(--h${level}-size\\);`));
  }
  // The caret on the blank line under a heading is drawn at the line's text size.
  assert.doesNotMatch(css, /\+ \.cm-line\.ray-notes-blank-line \{\n  font-size:/);
});

test("an indented quote inside a list keeps the same rule-to-text gap as other quotes", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const indent = css.match(/\.cm-line\.ray-notes-quote-after-list > :is\(\.cm-hmd-list-indent, \.cm-hmd-indent-in-quote\) \{[^}]*\}/)?.[0] ?? "";
  assert.match(indent, /position: absolute;/, "the indentation takes no width in the line");
  assert.match(indent, /transform: translateX\(calc\(-100% - 10px\)\);/, "it sits just left of the marker");
  assert.doesNotMatch(indent, /overflow: hidden/, "the caret stays visible inside the indentation");
  assert.match(css, /\.cm-line\.ray-notes-quote-after-list \{\n  padding-bottom: 0;/, "the rule is as tall as a quote outside a list");
  const offsets = (doc: string): string => {
    const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
    let style = "";
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      const attribute = value.spec.attributes?.style;
      if (state.doc.lineAt(from).number === state.doc.lines && typeof attribute === "string") style = attribute;
    });
    return style.match(/--ray-notes-quote-hidden-offset: [^;]+/)?.[0] ?? "";
  };
  assert.equal(offsets("- [ ] item\n  > quote"), offsets("> quote"));
  assert.equal(offsets("- [ ] item\n  >quote"), offsets(">quote"));
  assert.equal(offsets("- item\n> quote"), offsets("> quote"));
});

test("marks empty editor rows without styling whitespace-only rows", () => {
  const state = EditorState.create({
    doc: "First\n\n  \nSecond",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  const decoratedLines: number[] = [];
  state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
    if (value.spec.attributes?.class === "ray-notes-blank-line") {
      decoratedLines.push(state.doc.lineAt(from).number);
    }
  });
  assert.deepEqual(decoratedLines, [2]);
});

test("marks where a quote nests deeper so its own rule can start below the text above", () => {
  const state = EditorState.create({
    doc: "> one\n>> two\n>> two more\n> back\n>> again\n\n>> fresh",
    extensions: [rayNotesEditorDecorationsExtension]
  });
  const lines: number[] = [];
  state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
    const name = value.spec.attributes?.class;
    if (typeof name === "string" && name.includes("ray-notes-quote-nest-start")) lines.push(state.doc.lineAt(from).number);
  });
  assert.deepEqual(lines, [2, 5]);
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.ray-notes-quote-nest-start \{\n  padding-top: var\(--ray-notes-quote-nest-gap\);/, "real space above the nested quote");
  assert.match(css, /blockquote > blockquote:not\(:first-child\) \{\n  margin-block-start: var\(--ray-notes-quote-nest-gap\);/, "the same space in reading view");
});

test("the active quote line pulls its first row back only by spaces before the marker", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.cm-line\.ray-notes-quote-depth\.cm-active:not\(\.ray-notes-quote-after-list\) \{\n  --ray-notes-quote-indent: var\(--ray-notes-quote-leading-offset\);/);
  const leading = (doc: string): string => {
    const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
    let style = "";
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      const attribute = value.spec.attributes?.style;
      if (state.doc.lineAt(from).number === state.doc.lines && typeof attribute === "string") style = attribute;
    });
    return style.match(/--ray-notes-quote-leading-offset: [^;]+/)?.[0] ?? "";
  };
  assert.equal(leading(">> quote"), "--ray-notes-quote-leading-offset: -0px");
  assert.equal(leading("  > quote"), "--ray-notes-quote-leading-offset: -7px");
  assert.equal(leading("- item\n  > quote"), "--ray-notes-quote-leading-offset: -0px");
});

test("quote rows line up in every caret state and fold arrows stay left of the rule", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.cm-line\.ray-notes-quote-depth:not\(\.cm-active\) \{[^}]*--ray-notes-quote-indent: var\(--ray-notes-quote-leading-offset\);/, "hidden markers pull back only leading spaces");
  assert.match(css, /\.cm-line\.ray-notes-quote-depth \.cm-blockquote-border \{\n  display: inline-block;\n  width: 0;/, "nested placeholders take no width");
  assert.match(css, /\.ray-notes-quote-after-list\.cm-active \.cm-formatting-quote ~ \.cm-formatting-quote \{\n  display: inline-block;\n  width: 0;/, "deeper markers in a list hang too");
  assert.match(css, /\.cm-line\.ray-notes-quote-depth \.cm-fold-indicator \.collapse-indicator \{\n  inset-inline-end: calc\(var\(--ray-notes-quote-padding\) \+ var\(--ray-notes-quote-indent\) \+ 11px\);/);
  const listOffset = (doc: string): string => {
    const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
    let style = "";
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      const attribute = value.spec.attributes?.style;
      if (state.doc.lineAt(from).number === state.doc.lines && typeof attribute === "string") style = attribute;
    });
    return style.match(/--ray-notes-quote-list-active-offset: [^;]+/)?.[0] ?? "";
  };
  assert.equal(listOffset("- item\n  > quote"), "--ray-notes-quote-list-active-offset: -3.5px");
  assert.equal(listOffset("- item\n  >> quote"), "--ray-notes-quote-list-active-offset: -0px");
  assert.equal(listOffset("- item\n  > > quote"), "--ray-notes-quote-list-active-offset: -3.5px");
});

test("marks headings followed by an empty row so CSS needs no :has()", () => {
  const marked = (doc: string): number[] => {
    const state = EditorState.create({ doc, extensions: [rayNotesEditorDecorationsExtension] });
    const lines: number[] = [];
    state.field(rayNotesEditorDecorationsExtension).between(0, state.doc.length, (from, _to, value) => {
      if (value.spec.attributes?.class === "ray-notes-heading-before-blank") lines.push(state.doc.lineAt(from).number);
    });
    return lines;
  };
  assert.deepEqual(marked("# Title\n\nText\n### Sub\nText\n## Last"), [1]);
  assert.deepEqual(marked("> ## Quoted\n\n#tag\n\n```\n# code\n\n```"), [1]);
});

test("inserts and replaces heading levels without losing the cursor", () => {
  assert.deepEqual(headingEdit("Notes", 5, 2), { prefix: "## ", replaceEnd: 0, cursorCh: 8 });
  assert.deepEqual(headingEdit("# Notes", 7, 3), { prefix: "### ", replaceEnd: 2, cursorCh: 9 });
  assert.deepEqual(headingEdit("## Notes", 8, 2), { prefix: "", replaceEnd: 3, cursorCh: 5 });
});

test("toggles blockquote and list prefixes instead of nesting them", () => {
  assert.deepEqual(linePrefixEdit("Text", 4, "> "), { prefix: "> ", replaceEnd: 0, cursorCh: 6 });
  assert.deepEqual(linePrefixEdit("> Text", 6, "> "), { prefix: "", replaceEnd: 2, cursorCh: 4 });
  assert.deepEqual(linePrefixEdit("- [ ] Task", 10, "- [ ] "), {
    prefix: "", replaceEnd: 6, cursorCh: 4
  });
});

test("finds the active code fence and callout header", () => {
  assert.equal(codeFenceOpeningLine(["```ts", "const x = 1"], 1), 0);
  assert.equal(codeFenceOpeningLine(["```ts", "x", "```", "after"], 3), null);
  assert.equal(calloutHeaderLine(["> [!tip]", "> content", "after"], 1), 0);
  assert.equal(calloutHeaderLine(["> [!tip]", "> content", "after"], 2), null);
});

test("tracks the pointer across the complete native window bounds", () => {
  const bounds = { x: 100, y: 200, width: 600, height: 500 };
  assert.equal(pointInsideBounds({ x: 100, y: 200 }, bounds), true);
  assert.equal(pointInsideBounds({ x: 699, y: 699 }, bounds), true);
  assert.equal(pointInsideBounds({ x: 700, y: 699 }, bounds), false);
  assert.equal(pointInsideBounds({ x: 704, y: 704 }, bounds, 8), true);
  assert.equal(pointInsideBounds({ x: 708, y: 708 }, bounds, 8), false);
});

test("moves a minimal window only after a drag begins", () => {
  const bounds = { x: 100, y: 200, width: 300, height: 82 };
  assert.equal(draggedWindowBounds(bounds, { x: 10, y: 10 }, { x: 11, y: 11 }), null);
  assert.deepEqual(draggedWindowBounds(bounds, { x: 10, y: 10 }, { x: 30, y: 25 }), {
    x: 120, y: 215, width: 300, height: 82
  });
});

test("shrinks and restores at the nearest corner in each display quadrant", () => {
  const workArea = { x: 0, y: 24, width: 1440, height: 876 };
  const size = { width: 300, height: 82 };
  const cases = [
    { x: 20, y: 40, minimalX: 20, minimalY: 40 },
    { x: 800, y: 40, minimalX: 1120, minimalY: 40 },
    { x: 20, y: 360, minimalX: 20, minimalY: 798 },
    { x: 800, y: 360, minimalX: 1120, minimalY: 798 }
  ];
  for (const { x, y, minimalX, minimalY } of cases) {
    const normal = { x, y, width: 620, height: 520 };
    const minimal = anchoredWindowBounds(normal, size, workArea);
    assert.deepEqual(minimal, { x: minimalX, y: minimalY, ...size });
    assert.deepEqual(anchoredWindowBounds(minimal, normal, workArea), normal);
  }
});

test("anchors against the matched display when its coordinates are negative", () => {
  const workArea = { x: -1440, y: -900, width: 1440, height: 900 };
  const normal = { x: -640, y: -540, width: 620, height: 520 };
  const minimal = anchoredWindowBounds(normal, { width: 300, height: 82 }, workArea);
  assert.deepEqual(minimal, { x: -320, y: -102, width: 300, height: 82 });
  assert.deepEqual(anchoredWindowBounds(minimal, normal, workArea), normal);
});

test("keeps restored bounds inside the display work area", () => {
  const workArea = { x: 0, y: 0, width: 1440, height: 900 };
  const normal = { width: 620, height: 520 };
  assert.deepEqual(
    anchoredWindowBounds({ x: 500, y: 200, width: 300, height: 82 }, normal, workArea),
    { x: 500, y: 200, width: 620, height: 520 }
  );
  assert.deepEqual(
    anchoredWindowBounds({ x: 1120, y: 20, width: 300, height: 82 }, normal, workArea),
    { x: 800, y: 20, width: 620, height: 520 }
  );
  assert.deepEqual(
    anchoredWindowBounds({ x: 20, y: 798, width: 300, height: 82 }, normal, workArea),
    { x: 20, y: 360, width: 620, height: 520 }
  );
});

test("uses only Option to open a note in a new window", () => {
  assert.equal(usesNewWindowModifier({ altKey: true }), true);
  assert.equal(usesNewWindowModifier({ altKey: false }), false);
});

test("hides the window on bare Escape only when no overlay is open", () => {
  assert.equal(shouldHideWindowOnEscape({
    key: "Escape", hasModifier: false, isComposing: false, hasPluginOverlay: false, hasObsidianOverlay: false
  }), true);
  assert.equal(shouldHideWindowOnEscape({
    key: "Escape", hasModifier: false, isComposing: false, hasPluginOverlay: true, hasObsidianOverlay: false
  }), false);
  assert.equal(shouldHideWindowOnEscape({
    key: "Escape", hasModifier: true, isComposing: false, hasPluginOverlay: false, hasObsidianOverlay: false
  }), false);
  assert.equal(shouldHideWindowOnEscape({
    key: "Escape", hasModifier: false, isComposing: true, hasPluginOverlay: false, hasObsidianOverlay: false
  }), false);
});

test("records global shortcuts from physical keys instead of typed characters", () => {
  assert.equal(shortcutAccelerator({
    code: "KeyN", key: "Dead", metaKey: false, ctrlKey: false,
    altKey: true, shiftKey: false, platform: "darwin"
  }), "Alt+N");
  assert.equal(shortcutAccelerator({
    code: "KeyK", key: "k", metaKey: true, ctrlKey: false,
    altKey: false, shiftKey: true, platform: "darwin"
  }), "Command+Shift+K");
  assert.equal(shortcutAccelerator({
    code: "KeyN", key: "n", metaKey: false, ctrlKey: false,
    altKey: false, shiftKey: false, platform: "darwin"
  }), null);
});

test("formats recent note open times", () => {
  const now = 1_000_000_000;
  assert.equal(formatOpenedAt(now - 30_000, now), "Opened just now");
  assert.equal(formatOpenedAt(now - 7_200_000, now), "Opened 2 hours ago");
  assert.equal(formatOpenedAt(undefined, now), null);
});

test("sorts notes by persisted open time then by path", () => {
  const files = [{ path: "Ray Notes/B.md" }, { path: "Ray Notes/A.md" }, { path: "Ray Notes/C.md" }];
  assert.deepEqual(
    sortNotePaths(files, { "Ray Notes/C.md": 10, "Ray Notes/B.md": 20 }).map((file) => file.path),
    ["Ray Notes/B.md", "Ray Notes/C.md", "Ray Notes/A.md"]
  );
  assert.deepEqual(
    sortNotePaths(files, { "C.md": 10, "B.md": 20 }, (file) => file.path.slice("Ray Notes/".length))
      .map((file) => file.path),
    ["Ray Notes/B.md", "Ray Notes/C.md", "Ray Notes/A.md"]
  );
});

test("stores note paths relative to the configured notes folder", () => {
  assert.equal(relativeNotePath("Ray Notes", "Ray Notes/Note A.md"), "Note A.md");
  assert.equal(relativeNotePath("Ray Notes", "Ray Notes/Projects/Note B.md"), "Projects/Note B.md");
});

test("defers overlay shortcuts while IME composition is settling", () => {
  assert.equal(isImeInteractionPending(true, false, 0, 1000), true);
  assert.equal(isImeInteractionPending(false, true, 0, 1000), true);
  assert.equal(isImeInteractionPending(false, false, 950, 1000), true);
  assert.equal(isImeInteractionPending(false, false, 800, 1000), false);
});

test("defers editor focus until IME composition has settled", () => {
  assert.equal(imeFocusDelay(true, 0, 1000), 160);
  assert.equal(imeFocusDelay(false, 950, 1000), 110);
  assert.equal(imeFocusDelay(false, 800, 1000), 0);
  assert.equal(imeFocusDelay(false, 0, 1000), 0);
});

test("opening the link popover cannot turn the selection into a task", () => {
  assert.equal(restoreUnexpectedTaskPrefix("Link", "- [ ] Link"), "Link");
  assert.equal(restoreUnexpectedTaskPrefix("- [ ] Existing", "- [ ] Existing"), "- [ ] Existing");
});

test("keeps additional reading-view blank lines measurable", () => {
  assert.deepEqual(extraBlankLineGaps("First\n\nSecond"), [0]);
  assert.deepEqual(extraBlankLineGaps("First\n\n\nSecond\n\n\n\nThird"), [1, 2]);
});

test("limits background note reads without dropping items", async () => {
  let active = 0;
  let peak = 0;
  const completed: number[] = [];
  await forEachConcurrent([1, 2, 3, 4, 5], 2, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    completed.push(item);
    active -= 1;
  });
  assert.equal(peak, 2);
  assert.deepEqual(completed.sort((a, b) => a - b), [1, 2, 3, 4, 5]);
});

test("a callout header stays visible when the caret leaves it", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const header = css.match(/\.HyperMD-callout \.cm-formatting-quote\.cm-hmd-callout \{[^}]*\}/)?.[0] ?? "";
  assert.match(header, /display: inline;/);
  assert.match(header, /width: auto;/);
  assert.match(header, /font-size: inherit;/);
  const hidden = css.indexOf(".cm-line.ray-notes-quote-depth:not(.cm-active)\n  .cm-formatting-quote {");
  assert.ok(hidden >= 0 && hidden < css.indexOf(".HyperMD-callout .cm-formatting-quote.cm-hmd-callout {"),
    "the header rule must follow the rule that hides inactive quote markers");
});

test("hidden quote markers keep the line's full height for vertical caret moves", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const hidden = css.match(/\.cm-line\.ray-notes-quote-depth:not\(\.cm-active\)\n  \.cm-formatting-quote \{[^}]*\}/)?.[0] ?? "";
  assert.match(hidden, /width: 0;/);
  assert.match(hidden, /vertical-align: top;/);
  assert.match(hidden, /white-space: nowrap;/);
  assert.doesNotMatch(hidden, /font-size: 0/, "a zero-size marker reports its line start on the baseline");
});

test("a hidden list quote marker does not widen the line and lazy rules line up", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const marker = css.match(/\.cm-line\.ray-notes-quote-after-list \.ray-notes-quote-marker \{[^}]*\}/)?.[0] ?? "";
  assert.match(marker, /overflow: hidden;/);
  assert.match(marker, /vertical-align: top;/, "a clipped inline-block sits on its bottom edge and adds height");
  const lazy = css.match(/\.cm-line\.HyperMD-quote-lazy::before \{[^}]*\}/)?.[0] ?? "";
  assert.match(lazy, /transform: none;/);
  const lazyList = css.match(/\.cm-line\.HyperMD-quote-lazy\.HyperMD-list-line:not\(\.ray-notes-quote-depth\) \{[^}]*\}/)?.[0] ?? "";
  assert.match(lazyList, /animation: none;/, "Obsidian's own hanging indent places the bullet");
  assert.match(lazyList, /border-inline-start-width: calc\(16px \+ var\(--ray-notes-lazy-list-gap\)\);/);
  assert.match(css, /HyperMD-list-line:not\(\.ray-notes-quote-depth\)::before \{\n  transform: translateX\(calc\(-1 \* var\(--ray-notes-lazy-list-gap\)\)\);/);
});

test("window buttons hide outside the window instead of toggling visibility", () => {
  assert.deepEqual(trafficLightPosition(true), { x: 12, y: 23 });
  assert.ok(trafficLightPosition(false).x < -60, "all three buttons sit left of the window");
  assert.equal(trafficLightPosition(false).y, 23);
});

test("window chrome holds its state while the window is resized", () => {
  const bounds = { x: 100, y: 100, width: 600, height: 600 };
  const edge = { x: 702, y: 300 };
  assert.equal(chromePointerInside({ point: edge, bounds, shown: true, resizing: true }), true);
  assert.equal(chromePointerInside({ point: { x: 300, y: 300 }, bounds, shown: false, resizing: true }), false);
  assert.equal(chromePointerInside({ point: edge, bounds, shown: true, resizing: false }), true, "shown chrome tolerates the border");
  assert.equal(chromePointerInside({ point: edge, bounds, shown: false, resizing: false }), false);
  assert.equal(chromePointerInside({ point: { x: 720, y: 300 }, bounds, shown: true, resizing: false }), false);
  assert.equal(chromePointerInside({ point: { x: 300, y: 300 }, bounds, shown: null, resizing: true }), true);
});

test("text written on an image's line keeps a gap from the image", () => {
  assert.equal(imageWithText("- [ ] Colors ![[Pasted image 1.png]]Is this a caption?"), true);
  assert.equal(imageWithText("![[Pasted image 1.png]] after"), true);
  assert.equal(imageWithText("before ![shot](assets/a.jpg)"), true);
  assert.equal(imageWithText("![[Pasted image 1.png]]"), false);
  assert.equal(imageWithText("- [ ] ![[Pasted image 1.png|300]]  "), false);
  assert.equal(imageWithText("> ![[diagram.svg]]"), false);
  assert.equal(imageWithText("See [[Note]] and ![[Other note]]"), false, "a note embed is not an image");
  const classes = editorDecorations(EditorState.create({ doc: "Intro ![[a.png]] text\n![[b.png]]" }));
  const marked: number[] = [];
  classes.between(0, 100, (from, _to, deco) => {
    const attrs = (deco.spec as { attributes?: Record<string, string> }).attributes;
    if (attrs?.class?.includes("ray-notes-image-with-text")) marked.push(from);
  });
  assert.deepEqual(marked, [0]);
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.cm-line\.ray-notes-image-with-text \.internal-embed\.image-embed \{\n  margin-block: var\(--ray-notes-image-text-gap\);/);
});
