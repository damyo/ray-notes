import { EditorSelection, Prec, RangeSetBuilder, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, Direction, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const listMarker = /^(\s*)([-+*]|\d+[.)])(\s+)(?:\[[^\r\n]\](\s+))?/;
const quotePrefix = /^(\s*)((?:>\s*)+)/;

function indentColumns(value: string): number {
  return value.replace(/\t/g, "    ").length;
}

const imageEmbed = /!\[\[[^\]]+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\([^)]+\)/gi;

export function imageWithText(text: string): boolean {
  const withoutImages = text.replace(imageEmbed, "");
  if (withoutImages === text) return false;
  const rest = withoutImages
    .replace(/^\s*(?:>\s*)*(?:[-+*]|\d+[.)])?\s*(?:\[[^\]]\]\s*)?/, "");
  return rest.trim() !== "";
}

export function editorDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let activeList: { contentIndent: number; nesting: number; contentFrom: number; completed: boolean } | null = null;
  let continuedQuote: { depth: number; afterList: boolean; listIndent: number } | null = null;
  let afterBlank = false;
  let fence: string | null = null;
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    const codeFence = line.text.match(/^[\t ]*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (codeFence && codeFence[1][0] === fence[0]
        && codeFence[1].length >= fence.length && !codeFence[2].trim()) fence = null;
      continue;
    }
    if (codeFence && !(codeFence[1][0] === "`" && codeFence[2].includes("`"))) {
      fence = codeFence[1];
      continuedQuote = null;
      afterBlank = true;
      continue;
    }
    const marker = line.text.match(listMarker);
    const quote = line.text.match(quotePrefix);
    const startsBlock = /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|(?:[-*_]\s*){3,}$)/.test(line.text);
    const lazyQuote = !quote && continuedQuote !== null
      && line.text.trim() !== "" && !marker && !startsBlock;

    // Lets CSS hand a heading's bottom spacing to the blank line below it without :has().
    if (number < state.doc.lines && state.doc.line(number + 1).text === ""
      && /^ {0,3}(?:>\s*)*#{1,6}(?:\s|$)/.test(line.text)) {
      builder.add(line.from, line.from, Decoration.line({
        attributes: { class: "ray-notes-heading-before-blank" }
      }));
    }

    // An image written in the middle of a line breaks it into rows; mark the line so
    // CSS can keep the surrounding text from touching the image.
    if (imageWithText(line.text)) {
      builder.add(line.from, line.from, Decoration.line({
        attributes: { class: "ray-notes-image-with-text" }
      }));
    }

    const previousQuoteDepth = continuedQuote?.depth ?? 0;
    if (quote) {
      // Like Obsidian's reader, an unindented quote stays in the item only as a lazy
      // continuation; after a blank line it needs the item's content indentation.
      const insideList = activeList !== null
        && (!afterBlank || indentColumns(quote[1]) >= activeList.contentIndent);
      continuedQuote = {
        depth: (quote[2].match(/>/g) ?? []).length,
        afterList: insideList,
        listIndent: activeList ? Math.ceil(activeList.nesting / 4) : 0
      };
    } else if (!lazyQuote) {
      continuedQuote = null;
    }

    if (continuedQuote) {
      const depth = continuedQuote.depth;
      const offset = (depth - 1) * 14.5;
      const activeOffset = 0;
      const markerOffset = (depth - 1) * 9;
      // Inside a list the leading indentation is collapsed by CSS, not drawn as spaces.
      const whitespaceOffset = quote
        ? indentColumns((continuedQuote.afterList ? quote[2] : quote[0]).replace(/>/g, "")) * 3.5
        : 0;
      builder.add(line.from, line.from, Decoration.line({
        attributes: {
          class: `ray-notes-quote-depth${continuedQuote.afterList ? " ray-notes-quote-after-list" : ""}${lazyQuote ? " ray-notes-quote-lazy" : ""}${previousQuoteDepth > 0 && depth > previousQuoteDepth ? " ray-notes-quote-nest-start" : ""}`,
          style: [
            `--ray-notes-quote-depth: ${depth}`,
            `--ray-notes-quote-list-indent: ${continuedQuote.listIndent}em`,
            `--ray-notes-quote-offset: ${offset}px`,
            `--ray-notes-quote-active-offset: ${activeOffset}px`,
            `--ray-notes-quote-marker-offset: ${markerOffset}px`,
            `--ray-notes-quote-whitespace-offset: ${whitespaceOffset}px`,
            `--ray-notes-quote-hidden-offset: -${markerOffset + whitespaceOffset}px`,
            // Spaces before the first marker stay visible on the active line.
            `--ray-notes-quote-leading-offset: -${quote && !continuedQuote.afterList ? indentColumns(quote[1]) * 3.5 : 0}px`,
            // Inside a list only the first marker keeps its following space on the active line.
            `--ray-notes-quote-list-active-offset: -${quote && continuedQuote.afterList
              ? indentColumns(quote[2].slice(1).match(/^\s*/)?.[0] ?? "") * 3.5 : 0}px`
          ].join("; ")
        }
      }));
    }

    if (marker) {
      const nesting = indentColumns(marker[1]);
      activeList = {
        // A task's checkbox is content, not part of Markdown's list indentation.
        contentIndent: nesting + marker[2].length + indentColumns(marker[3]),
        nesting,
        contentFrom: line.from + marker[0].length,
        completed: marker[4] !== undefined && /\[[xX]\]/.test(marker[0])
      };
      afterBlank = false;
    } else {
      const blank = line.text.trim() === "";
      if (line.text === "") {
        builder.add(line.from, line.from, Decoration.line({
          attributes: { class: "ray-notes-blank-line" }
        }));
      }
      const leading = indentColumns(line.text.match(/^\s*/)?.[0] ?? "");
      if (!blank && activeList && leading < activeList.contentIndent) {
        activeList = null;
      } else if (activeList && (!blank || leading >= activeList.contentIndent)
        && (!afterBlank || blank || leading < activeList.contentIndent + 4)) {
        builder.add(line.from, line.from, Decoration.line({
          attributes: {
            class: `ray-notes-list-continuation${activeList.completed ? " ray-notes-task-completed" : ""}`,
            "data-ray-notes-list-content-from": String(activeList.contentFrom)
          }
        }));
      }
      // Blank lines may separate paragraphs in the same item. Keep intentional code intact.
      afterBlank = blank || (afterBlank && !!activeList && leading >= activeList.contentIndent + 4);
    }

    if (quote && continuedQuote?.afterList) {
      const markerFrom = line.from + quote[1].length;
      builder.add(markerFrom, markerFrom + 1, Decoration.mark({ class: "ray-notes-quote-marker" }));
    }
  }

  return builder.finish();
}

export const rayNotesEditorDecorationsExtension = StateField.define<DecorationSet>({
  create: editorDecorations,
  update(decorations, transaction) {
    return transaction.docChanged
      ? editorDecorations(transaction.state)
      : decorations.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field)
});

export function insertListLineBreak(view: EditorView): boolean {
  return insertListBreak(view, "line");
}

export function insertNextListItem(view: EditorView): boolean {
  return insertListBreak(view, "item");
}

function insertListBreak(view: EditorView, kind: "line" | "item"): boolean {
  if (!view.dom.ownerDocument.body.matches(".ray-notes-window") || view.composing) return false;
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  if (kind === "item" && Array.from(view.dom.ownerDocument.querySelectorAll<HTMLElement>(
    ".suggestion-container, .suggestion-popover"
  )).some(element => element.getClientRects().length > 0)) return false;
  const { from } = state.selection.main;
  const line = state.doc.lineAt(from);
  const element = view.domAtPos(from).node;
  const parent = element.nodeType === 1 ? element as Element : element.parentElement;
  if (parent?.closest(".HyperMD-codeblock, .HyperMD-quote")) return false;
  let marker = line.text.match(listMarker);
  if (marker && !parent?.closest(".HyperMD-list-line")) return false;
  if (kind === "item" && marker) {
    // Handle empty items here too: native list state may lag behind an inserted marker.
    if (from < line.from + marker[0].length
      || !/^(?:\[[^\r\n]\])?\s*$/.test(line.text.slice(marker[0].length))) return false;
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: "" },
      selection: EditorSelection.cursor(line.from),
      scrollIntoView: true,
      userEvent: "input.type"
    });
    return true;
  }
  // A blank plain paragraph after exiting must not inherit the previous item's marker.
  if (kind === "item" && !line.text) return false;
  if (!marker) {
    state.field(rayNotesEditorDecorationsExtension).between(line.from, line.from, (_from, _to, value) => {
      const { attributes } = value.spec as { attributes?: Record<string, string> };
      const contentFrom = attributes?.["data-ray-notes-list-content-from"];
      if (contentFrom !== undefined) marker = state.doc.lineAt(Number(contentFrom)).text.match(listMarker);
    });
  }
  if (!marker || from < line.from + (line.text.match(/^\s*/)?.[0].length ?? 0)
    || (line.text.match(listMarker) && from < line.from + marker[0].length)) return false;
  let prefix = marker[1] + " ".repeat(marker[2].length + indentColumns(marker[3]));
  if (kind === "item") {
    const ordered = marker[2].match(/^(\d+)([.)])$/);
    const nextMarker = ordered ? `${Number(ordered[1]) + 1}${ordered[2]}` : marker[2];
    prefix = marker[1] + nextMarker + marker[3] + (marker[4] !== undefined ? `[ ]${marker[4]}` : "");
  }
  const emptyContinuation = kind === "item" && !line.text.trim();
  const replaceFrom = emptyContinuation ? line.from : from;
  const text = `${emptyContinuation ? "" : "\n"}${prefix}`;
  view.dispatch({
    changes: { from: replaceFrom, to: emptyContinuation ? line.to : from, insert: text },
    selection: EditorSelection.cursor(replaceFrom + text.length),
    scrollIntoView: true,
    userEvent: "input.type"
  });
  return true;
}

type ListAlignmentChange = { from: number; offset: number | undefined };
const listAlignmentEffect = StateEffect.define<ListAlignmentChange[]>();

export const listAlignmentOffsets = StateField.define<ReadonlyMap<number, number>>({
  create: () => new Map(),
  update(offsets, transaction) {
    if (transaction.docChanged) offsets = new Map();
    for (const effect of transaction.effects) {
      if (!effect.is(listAlignmentEffect)) continue;
      const next = new Map(offsets);
      for (const { from, offset } of effect.value) {
        if (offset === undefined) next.delete(from);
        else next.set(from, offset);
      }
      offsets = next;
    }
    return offsets;
  },
  provide: field => EditorView.decorations.from(field, offsets => Decoration.set(
    Array.from(offsets, ([from, offset]) => Decoration.line({ attributes: {
      style: `--ray-notes-list-continuation-offset: ${offset}px`
    } }).range(from)), true
  ))
});

export class ListContinuationAlignment {
  private readonly widths = new Map<number, number>();
  private characterWidth = 0;
  private destroyed = false;
  private readonly view: EditorView;
  private observedDocument: Document | null = null;
  private layoutObserver: MutationObserver | null = null;

  private readonly refreshLayout = (): void => {
    if (this.destroyed) return;
    this.widths.clear();
    this.schedule();
  };

  constructor(view: EditorView) {
    this.view = view;
    this.observeLayout();
  }

  update(update: ViewUpdate): void {
    this.observeLayout();
    if (update.docChanged || this.characterWidth !== this.view.defaultCharacterWidth) this.widths.clear();
    if (update.docChanged || update.viewportChanged || update.geometryChanged
      || update.selectionSet || update.focusChanged || update.transactions?.some(transaction => transaction.reconfigured)) {
      this.schedule();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopObservingLayout();
  }

  private stopObservingLayout(): void {
    this.layoutObserver?.disconnect();
    this.layoutObserver = null;
    this.observedDocument?.removeEventListener("load", this.refreshLayout, true);
    this.observedDocument?.fonts?.removeEventListener("loadingdone", this.refreshLayout);
    this.observedDocument = null;
  }

  private observeLayout(): void {
    const doc = this.view.dom.ownerDocument;
    if (doc === this.observedDocument) return;
    this.stopObservingLayout();
    this.observedDocument = doc;
    const Observer = doc.defaultView?.MutationObserver;
    if (Observer) {
      this.layoutObserver = new Observer(records => {
        if (this.destroyed || this.observedDocument !== doc) return;
        const layoutClasses = (value: string | null): string => (value ?? "").split(/\s+/)
          .filter(name => /^(ray-notes-(window|raycast-style|custom-font-size|minimal)|theme-(dark|light))$/.test(name))
          .sort().join(" ");
        const appearanceChanged = records.some(record => record.target === doc.body
          && layoutClasses(record.oldValue) !== layoutClasses(doc.body.className));
        if (!appearanceChanged && !doc.body.matches(".ray-notes-window.ray-notes-raycast-style")) return;
        // Applying our own line offset must not start another measurement cycle.
        const withoutOffset = (style: string | null): string => (style ?? "")
          .replace(/--ray-notes-list-continuation-offset\s*:[^;]*;?/g, "").trim();
        if (appearanceChanged) this.refreshLayout();
        else if (records.some(record => record.target !== doc.body && (record.attributeName !== "style"
          || withoutOffset(record.oldValue) !== withoutOffset((record.target as Element).getAttribute("style"))))) {
          this.schedule();
        }
      });
      // Popout styling and native list indentation can arrive after the editor's first measurement.
      this.layoutObserver.observe(doc.body, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
      this.layoutObserver.observe(this.view.contentDOM, {
        attributes: true, attributeFilter: ["class", "style"], attributeOldValue: true,
        childList: true, subtree: true
      });
    }
    doc.addEventListener("load", this.refreshLayout, true);
    doc.fonts?.addEventListener("loadingdone", this.refreshLayout);
    void doc.fonts?.ready.then(() => {
      if (!this.destroyed && this.observedDocument === doc) this.refreshLayout();
    });
    this.refreshLayout();
  }

  private schedule(): void {
    this.view.requestMeasure({
      key: this,
      read: () => this.measure(),
      write: (changes) => {
        const doc = this.view.state.doc;
        // CodeMirror forbids transactions inside its measurement/update cycle.
        queueMicrotask(() => {
          if (this.destroyed || this.view.state.doc !== doc) return;
          const offsets = this.view.state.field(listAlignmentOffsets);
          if (changes.some(({ from, offset }) => offsets.get(from) !== offset)) {
            this.view.dispatch({ effects: listAlignmentEffect.of(changes) });
          }
        });
      }
    });
  }

  private contentInset(element: HTMLElement, contentFrom: number): number | undefined {
    const { view } = this;
    const caret = view.coordsAtPos(contentFrom, 1);
    if (!caret) return undefined;
    const bounds = element.getBoundingClientRect();
    if (bounds.right <= bounds.left || !view.scaleX) return undefined;
    const width = (view.textDirectionAt(contentFrom) === Direction.RTL
      ? bounds.right - caret.right : caret.left - bounds.left) / view.scaleX;
    return Number.isFinite(width) && width >= 0 ? width : undefined;
  }

  private measure(): ListAlignmentChange[] {
    const { view } = this;
    if (!view.dom.ownerDocument.body.matches(".ray-notes-window.ray-notes-raycast-style")) return [];
    this.characterWidth = view.defaultCharacterWidth;
    const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(
      ":scope > .cm-line.HyperMD-list-line, :scope > .cm-line.ray-notes-list-continuation"
    ));
    const elements = new Map<number, HTMLElement>();
    for (const element of lines) elements.set(view.state.doc.lineAt(view.posAtDOM(element)).from, element);
    for (const [from, element] of elements) {
      const marker = view.state.doc.lineAt(from).text.match(listMarker);
      if (!marker || element.classList.contains("ray-notes-quote-depth")) continue;
      const contentFrom = from + marker[0].length;
      const width = this.contentInset(element, contentFrom);
      if (width !== undefined) this.widths.set(contentFrom, width);
    }
    return lines.filter(element => element.classList.contains("ray-notes-list-continuation")
      && !element.classList.contains("ray-notes-quote-depth"))
      .map(element => {
        const line = view.state.doc.lineAt(view.posAtDOM(element));
        const contentFrom = line.from + (line.text.match(/^\s*/)?.[0].length ?? 0);
        const currentInset = this.contentInset(element, contentFrom);
        // shortcut: Off-screen parents fall back to native indentation until their first measurement.
        const parentInset = this.widths.get(Number(element.dataset.rayNotesListContentFrom));
        return { from: line.from, offset: currentInset !== undefined && parentInset !== undefined
          ? parentInset - currentInset : undefined };
      });
  }
}

const quoteIndentRefresh = StateEffect.define<null>();
const quoteIndentValue = "var(--ray-notes-quote-indent)";
const quoteIndentLine = Decoration.line({ attributes: { style: `text-indent: ${quoteIndentValue} !important` } });

/** Quote lines whose hanging indent Ray Notes styling takes over from Obsidian. */
export function quoteIndentDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const decorations = state.field(rayNotesEditorDecorationsExtension, false);
  decorations?.between(0, state.doc.length, (from, _to, value) => {
    const name = (value.spec as { attributes?: Record<string, string> }).attributes?.class;
    if (typeof name === "string" && name.split(" ").includes("ray-notes-quote-depth")) {
      builder.add(from, from, quoteIndentLine);
    }
  });
  return builder.finish();
}

// Obsidian writes its hanging indent into the line's inline style, both as a line
// decoration and, while re-measuring an edited line, directly on the element. The quote
// indent is set here rather than in styles.css: as an important line decoration, and put
// back before paint whenever a direct write replaces it. Other windows keep Obsidian's own.
class QuoteIndent {
  decorations: DecorationSet = Decoration.none;
  private enabled = false;
  private observer: MutationObserver | null = null;
  private lineObserver: MutationObserver | null = null;
  private observedDocument: Document | null = null;
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    this.observe();
    this.refresh();
  }

  update(update: ViewUpdate): void {
    this.observe();
    if (update.docChanged || this.isEnabled() !== this.enabled
      || update.transactions.some(transaction => transaction.effects.some(effect => effect.is(quoteIndentRefresh)))) {
      this.refresh();
    }
  }

  destroy(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.lineObserver?.disconnect();
    this.lineObserver = null;
    this.observedDocument = null;
  }

  private isEnabled(): boolean {
    return this.view.dom.ownerDocument.body.matches(".ray-notes-window.ray-notes-raycast-style");
  }

  private restoreLineIndent(records: MutationRecord[]): void {
    if (!this.enabled) return;
    for (const record of records) {
      const line = record.target as HTMLElement;
      if (line.parentElement !== this.view.contentDOM || !line.classList.contains("ray-notes-quote-depth")) continue;
      // Obsidian only watches text and child nodes, so this write does not make it measure again.
      if (line.style.getPropertyPriority("text-indent") !== "important") {
        line.style.setProperty("text-indent", quoteIndentValue, "important");
      }
    }
  }

  private refresh(): void {
    this.enabled = this.isEnabled();
    this.decorations = this.enabled ? quoteIndentDecorations(this.view.state) : Decoration.none;
  }

  private observe(): void {
    const doc = this.view.dom.ownerDocument;
    if (doc === this.observedDocument) return;
    this.observer?.disconnect();
    this.observedDocument = doc;
    const Observer = doc.defaultView?.MutationObserver;
    if (!Observer) return;
    this.observer = new Observer(() => {
      if (this.isEnabled() === this.enabled) return;
      // CodeMirror forbids dispatching from inside its own update cycle.
      queueMicrotask(() => {
        if (this.observedDocument === doc) this.view.dispatch({ effects: quoteIndentRefresh.of(null) });
      });
    });
    this.observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    this.lineObserver?.disconnect();
    this.lineObserver = new Observer(records => this.restoreLineIndent(records));
    this.lineObserver.observe(this.view.contentDOM, { attributes: true, attributeFilter: ["style"], subtree: true });
  }
}

export const rayNotesEditorExtension = [
  ViewPlugin.fromClass(QuoteIndent, { decorations: plugin => plugin.decorations }),
  rayNotesEditorDecorationsExtension,
  listAlignmentOffsets,
  ViewPlugin.fromClass(ListContinuationAlignment),
  Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey
        || event.isComposing || (event as unknown as { keyCode?: number }).keyCode === 229
        || event.defaultPrevented) return false;
      return event.shiftKey ? insertListLineBreak(view) : insertNextListItem(view);
    }
  })),
  EditorView.scrollMargins.of(() => ({ top: 60, bottom: 70 }))
];
