"use client";

import {
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import {
  type Diagnostic as CmDiagnostic,
  lintGutter,
  lintKeymap,
  setDiagnostics,
} from "@codemirror/lint";
import {
  highlightSelectionMatches,
  openSearchPanel,
  searchKeymap,
} from "@codemirror/search";
import { EditorSelection, EditorState } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import type { Diagnostic } from "@/lib/api/types/Diagnostic";
import { type GhostHooks, ghostText } from "@/lib/editor/ghost-text-view";
import { droppedImage, pastedImage } from "@/lib/editor/image-input";
import {
  insertAt,
  insertMarks,
  markAt,
  unmark,
} from "@/lib/editor/insert-marks";
import {
  type CompletionProject,
  latexCompletion,
} from "@/lib/editor/latex-completion";
import { searchPanel } from "@/lib/editor/search-panel";
import { offsetOf, type Place, placeAt } from "@/lib/workspace/memory";

/** Commands the editor triggers in the workspace. */
export type EditorActions = {
  save: () => void;
  compile: () => void;
  syncToPdf: () => void;
  /** Ghost text suggestions: how to ask for them and when. */
  suggest: GhostHooks;
  /** What completion offers from the project. */
  completion: () => CompletionProject;
  /**
   * An image pasted or dropped at `pos`, to turn into LaTeX. Returns false when the
   * workspace does not take it (not a LaTeX file); the editor then does what it always does.
   */
  imageInput: (file: File, pos: number) => boolean;
};

export type CodeEditorHandle = {
  /** Selects `length` characters at a 1-based line (and column) and scrolls them into view. */
  goTo: (line: number, column?: number | null, length?: number) => void;
  /** 1-based line and column of the main cursor. */
  cursor: () => { line: number; column: number } | null;
  /** The main selection (empty text when nothing is selected). */
  selection: () => { from: number; to: number; text: string } | null;
  /**
   * Replaces `expected` at `from`-`to` with `text`, or the unique other occurrence of
   * `expected` if the document moved. Returns false if it cannot be found.
   */
  replace: (
    from: number,
    to: number,
    expected: string,
    text: string,
  ) => boolean;
  focus: () => void;
  /** Opens find and replace, with the selected text as the search. */
  openSearch: () => void;
  /** Remembers a position (the cursor by default) to insert text at later; returns its id. */
  mark: (pos?: number) => string | null;
  /**
   * Inserts `text` at a remembered position (at the cursor if the text around it was
   * deleted) as one undoable change.
   */
  insertAtMark: (id: string, text: string) => void;
  /** Forgets a remembered position. */
  clearMark: (id: string) => void;
};

const highlightStyle = HighlightStyle.define([
  { tag: tags.tagName, color: "var(--cm-command)" },
  { tag: tags.atom, color: "var(--cm-environment)" },
  { tag: tags.keyword, color: "var(--cm-math)" },
  { tag: tags.comment, color: "var(--cm-comment)", fontStyle: "italic" },
  { tag: tags.bracket, color: "var(--cm-bracket)" },
  { tag: [tags.string, tags.number], color: "var(--cm-string)" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const theme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "14px",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
  },
  ".cm-scroller": {
    fontFamily:
      "ui-monospace, SFMono-Regular, 'JetBrains Mono', Menlo, Consolas, monospace",
    lineHeight: "1.6",
  },
  ".cm-content": { caretColor: "var(--foreground)", paddingBottom: "40vh" },
  ".cm-cursor": { borderLeftColor: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    { backgroundColor: "var(--cm-selection) !important" },
  ".cm-activeLine": { backgroundColor: "var(--cm-active-line)" },
  ".cm-gutters": {
    backgroundColor: "var(--background)",
    color: "var(--cm-gutter)",
    border: "none",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--cm-active-line)",
    color: "var(--foreground)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--panel)",
    border: "1px solid var(--border)",
    color: "var(--foreground)",
  },
  // The completion list looks like the app's menus.
  ".cm-tooltip.cm-tooltip-autocomplete": {
    border: "none",
    borderRadius: "12px",
    padding: "4px",
    backgroundColor: "var(--card)",
    boxShadow:
      "0 0 0 0.5px var(--border), 0 12px 32px -4px var(--shadow-color), 0 4px 10px -2px var(--shadow-color)",
    overflow: "hidden",
    "& > ul": {
      fontFamily: "inherit",
      fontSize: "13px",
      minWidth: "220px",
      maxWidth: "min(460px, 90vw)",
      maxHeight: "15em",
    },
    "& > ul > li": {
      display: "flex",
      alignItems: "baseline",
      gap: "12px",
      padding: "3px 8px",
      borderRadius: "8px",
      lineHeight: "1.5",
    },
    "& > ul > li[aria-selected]": {
      backgroundColor: "var(--accent)",
      color: "var(--on-accent)",
    },
  },
  ".cm-completionLabel": {
    flexShrink: "0",
    maxWidth: "26ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-completionDetail": {
    flex: "1",
    minWidth: "0",
    marginLeft: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
    textAlign: "right",
    fontStyle: "normal",
    opacity: "0.65",
  },
  ".cm-snippetField": { backgroundColor: "var(--fill)" },
  ".cm-panels": {
    backgroundColor: "var(--panel)",
    color: "var(--foreground)",
  },
});

/** Creates the state of one document. `actions` is read when a key binding fires. */
export function createEditorState(
  text: string,
  actions: { current: EditorActions },
): EditorState {
  return EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      latexCompletion(() => actions.current.completion()),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      searchPanel,
      lintGutter(),
      StreamLanguage.define(stex),
      syntaxHighlighting(highlightStyle),
      EditorView.lineWrapping,
      theme,
      ghostText(() => actions.current.suggest),
      insertMarks,
      EditorView.domEventHandlers({
        paste(event, view) {
          const file = pastedImage(event.clipboardData);
          if (!file) return false;
          if (!actions.current.imageInput(file, view.state.selection.main.head))
            return false;
          event.preventDefault();
          return true;
        },
        drop(event, view) {
          const file = droppedImage(event.dataTransfer);
          if (!file) return false;
          const pos =
            view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
            view.state.selection.main.head;
          if (!actions.current.imageInput(file, pos)) return false;
          event.preventDefault();
          return true;
        },
      }),
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            actions.current.save();
            return true;
          },
        },
        {
          key: "Mod-Enter",
          preventDefault: true,
          run: () => {
            actions.current.compile();
            return true;
          },
        },
        {
          key: "Mod-Alt-ArrowRight",
          preventDefault: true,
          run: () => {
            actions.current.syncToPdf();
            return true;
          },
        },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...completionKeymap,
        ...lintKeymap,
        indentWithTab,
      ]),
    ],
  });
}

function toCmDiagnostics(
  state: EditorState,
  diagnostics: Diagnostic[],
): CmDiagnostic[] {
  return diagnostics.flatMap((diagnostic) => {
    if (diagnostic.line === null) return [];
    const lineNumber = Math.min(Math.max(diagnostic.line, 1), state.doc.lines);
    const line = state.doc.line(lineNumber);
    return [
      {
        from: line.from,
        to: line.to,
        severity:
          diagnostic.severity === "error"
            ? "error"
            : diagnostic.severity === "warning"
              ? "warning"
              : "info",
        source: diagnostic.source,
        message: diagnostic.details
          ? `${diagnostic.message}\n${diagnostic.details}`
          : diagnostic.message,
      },
    ];
  });
}

/** Room above the first text when scrolling back to it; CodeMirror's own default. */
const TOP_MARGIN = 5;

/** The first text on screen. */
function topOf(view: EditorView): Place {
  const pos = view.posAtCoords(
    {
      x: view.contentDOM.getBoundingClientRect().left + 1,
      y: view.scrollDOM.getBoundingClientRect().top + TOP_MARGIN + 1,
    },
    false,
  );
  return placeAt(view.state, pos);
}

/** Back to the text that was at the top, or to the cursor of a file not shown before. */
function scrollBack(state: EditorState, top: Place | undefined) {
  return top
    ? EditorView.scrollIntoView(offsetOf(state, top), {
        y: "start",
        yMargin: TOP_MARGIN,
      })
    : EditorView.scrollIntoView(state.selection.main.head, { y: "center" });
}

/**
 * The CodeMirror view. It shows the document state owned by the store and reports every
 * change through `onChange`; switching documents swaps the whole state, so each file keeps
 * its own undo history. The state is read from `getState` (not passed as a prop) so a
 * re-render can never put back a state older than what the user just typed.
 */
export function CodeEditor({
  path,
  revision,
  fontSize,
  getState,
  diagnostics,
  tops,
  onChange,
  onScroll,
  onView,
  handle,
}: {
  path: string;
  /** Changes when the store replaced the document's state (load, reload from disk). */
  revision: number;
  fontSize: number;
  getState: (path: string) => EditorState | null;
  diagnostics: Diagnostic[];
  /** The first text on screen in each file, kept up to date here. */
  tops: Map<string, Place>;
  onChange: (path: string, state: EditorState) => void;
  onScroll: () => void;
  onView: (view: EditorView | null) => void;
  handle?: Ref<CodeEditorHandle>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const current = useRef({ path, onChange, onScroll });
  current.current = { path, onChange, onScroll };
  /** The file in the view: `path`, once the effect below has swapped it in. */
  const shown = useRef(path);

  // Create the view once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: later states are swapped in below.
  useEffect(() => {
    const initial = getState(path);
    if (!parent.current || !initial) return;
    shown.current = path;
    const editor = new EditorView({
      state: initial,
      parent: parent.current,
      scrollTo: scrollBack(initial, tops.get(path)),
      dispatchTransactions(transactions, target) {
        target.update(transactions);
        current.current.onChange(current.current.path, target.state);
      },
    });
    editor.scrollDOM.addEventListener(
      "scroll",
      () => {
        // Hidden with its page: there is no first text.
        if (editor.scrollDOM.clientHeight === 0) return;
        tops.set(shown.current, topOf(editor));
        current.current.onScroll();
      },
      { passive: true },
    );
    view.current = editor;
    onView(editor);
    return () => {
      onView(null);
      editor.destroy();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dom.style.fontSize = `${fontSize}px`;
    editor.requestMeasure();
  }, [fontSize]);

  // Show another document, or a state the store replaced.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` signals a new state.
  useEffect(() => {
    const editor = view.current;
    const latest = getState(path);
    if (!editor || !latest) return;
    const renamed = editor.state === latest && shown.current !== path;
    shown.current = path;
    if (renamed) {
      tops.set(path, topOf(editor));
    } else if (editor.state !== latest) {
      editor.setState(latest);
      editor.dispatch({ effects: scrollBack(latest, tops.get(path)) });
    }
  }, [path, revision, getState]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-apply after a document switch.
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch(
      setDiagnostics(editor.state, toCmDiagnostics(editor.state, diagnostics)),
    );
  }, [diagnostics, path, revision]);

  useImperativeHandle(
    handle,
    () => ({
      goTo(line, column, length = 0) {
        const editor = view.current;
        if (!editor) return;
        const target = editor.state.doc.line(
          Math.min(Math.max(line, 1), editor.state.doc.lines),
        );
        const pos = Math.min(
          target.from + Math.max((column ?? 1) - 1, 0),
          target.to,
        );
        editor.dispatch({
          selection: EditorSelection.single(
            pos,
            Math.min(pos + length, target.to),
          ),
          effects: EditorView.scrollIntoView(pos, { y: "center" }),
        });
        editor.focus();
      },
      cursor() {
        const editor = view.current;
        if (!editor) return null;
        const head = editor.state.selection.main.head;
        const line = editor.state.doc.lineAt(head);
        return { line: line.number, column: head - line.from + 1 };
      },
      selection() {
        const editor = view.current;
        if (!editor) return null;
        const { from, to } = editor.state.selection.main;
        return { from, to, text: editor.state.sliceDoc(from, to) };
      },
      replace(from, to, expected, text) {
        const editor = view.current;
        if (!editor || !expected) return false;
        let start = from;
        if (editor.state.sliceDoc(from, to) !== expected) {
          const doc = editor.state.doc.toString();
          start = doc.indexOf(expected);
          if (start === -1 || doc.indexOf(expected, start + 1) !== -1)
            return false;
        }
        editor.dispatch({
          changes: { from: start, to: start + expected.length, insert: text },
          selection: EditorSelection.range(start, start + text.length),
          scrollIntoView: true,
        });
        editor.focus();
        return true;
      },
      focus() {
        view.current?.focus();
      },
      openSearch() {
        if (view.current) openSearchPanel(view.current);
      },
      mark(pos) {
        const editor = view.current;
        if (!editor) return null;
        const id = crypto.randomUUID();
        const at = Math.min(
          Math.max(pos ?? editor.state.selection.main.head, 0),
          editor.state.doc.length,
        );
        editor.dispatch({ effects: markAt(id, at) });
        return id;
      },
      insertAtMark(id, text) {
        const editor = view.current;
        if (!editor) return;
        editor.dispatch(insertAt(editor.state, id, text));
        editor.focus();
      },
      clearMark(id) {
        view.current?.dispatch({ effects: unmark(id) });
      },
    }),
    [],
  );

  return <div ref={parent} className="h-full min-h-0 overflow-hidden" />;
}
