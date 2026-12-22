/**
 * Completion for LaTeX: commands, environments, and what the project itself defines: labels,
 * citation keys, macros and files. It offers only keys that already exist in the project.
 */
import {
  acceptCompletion,
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  closeCompletion,
  insertBracket,
  insertCompletionText,
  pickedCompletion,
  selectedCompletion,
  snippet,
} from "@codemirror/autocomplete";
import { type EditorState, type Extension, Prec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type { ProjectSymbols } from "@/lib/api/types/ProjectSymbols";
import { extension, fileKind } from "@/lib/files/paths";
import { isLatexFile } from "./ghost-text";
import {
  DOCUMENT_CLASSES,
  LATEX_COMMANDS,
  LATEX_ENVIRONMENTS,
  PACKAGE_NAMES,
} from "./latex-commands";

/** What the workspace knows about the project; read each time completion opens. */
export type CompletionProject = {
  /** The open file. */
  path: string | null;
  /** Paths of the project's files. TeX runs in the project's root folder. */
  files: readonly string[];
  /** `null` until loaded. */
  symbols: ProjectSymbols | null;
};

type Apply = Exclude<Completion["apply"], string | undefined>;

// --- where the cursor is ---------------------------------------------------------------

/** Whether the end of `before` (a line up to the cursor) is in a comment. */
export function inComment(before: string): boolean {
  return /(?:^|[^\\])(?:\\\\)*%/.test(before);
}

/** The `\command[…]{…` the cursor is in: its name, and where its unclosed argument starts. */
export function argumentAt(
  before: string,
): { command: string; start: number } | null {
  let depth = 0;
  for (let at = before.length - 1; at >= 0; at -= 1) {
    const ch = before[at];
    if ((ch !== "{" && ch !== "}") || before[at - 1] === "\\") continue;
    if (ch === "}") {
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
    } else {
      const command = /\\([a-zA-Z]+)\*?\s*(?:\[[^[\]]*\]\s*)*$/.exec(
        before.slice(0, at),
      );
      return command ? { command: command[1], start: at + 1 } : null;
    }
  }
  // `\hyperref[label]{text}` takes its label in square brackets.
  const label = /\\hyperref\[([^\]]*)$/.exec(before);
  return label
    ? { command: "hyperref", start: before.length - label[1].length }
    : null;
}

/** Environments still open at the end of `before`, the innermost last. */
export function openEnvironments(before: string): string[] {
  const open: string[] = [];
  for (const [, kind, name] of environmentMarks(before)) {
    if (kind === "begin") {
      open.push(name);
    } else {
      const at = open.lastIndexOf(name);
      if (at !== -1) open.length = at;
    }
  }
  return open;
}

function environmentMarks(text: string) {
  return text
    .replace(/(^|[^\\])%.*$/gm, "$1")
    .matchAll(/\\(begin|end)\{([^{}\n]*)\}/g);
}

/** Whether a `\begin{` between `before` and `after` already has its own `\end`. */
export function hasOwnEnd(before: string, after: string): boolean {
  let depth = 0;
  let unmatched = 0;
  for (const [, kind] of environmentMarks(after)) {
    if (kind === "begin") depth += 1;
    else if (depth > 0) depth -= 1;
    else unmatched += 1;
  }
  return unmatched > openEnvironments(before).length;
}

// --- applying a completion -------------------------------------------------------------

/** Inserts `\name` and opens its arguments. */
function applyCommand(name: string, args: number): Apply {
  return (view, completion, from, to) => {
    const next = view.state.sliceDoc(to, to + 1);
    if (args > 1 && next !== "{" && next !== "[") {
      const fields = "{#{}}".repeat(args);
      snippet(`\\${name}${fields}`)(view, completion, from, to);
      return;
    }
    view.dispatch({
      ...insertCompletionText(view.state, `\\${name}`, from, to),
      annotations: pickedCompletion.of(completion),
    });
    if (args === 0 || next === "{" || next === "[") return;
    // As if typed: `}` then types over the closing brace, and completion opens for the argument.
    const brace = insertBracket(view.state, "{");
    if (brace) {
      view.dispatch(brace);
    } else {
      const at = view.state.selection.main.head;
      view.dispatch({
        changes: { from: at, insert: "{}" },
        selection: { anchor: at + 1 },
        userEvent: "input.type",
      });
    }
  };
}

/** Completes `\begin{name}` with its body and `\end{name}`. */
function applyEnvironment(name: string, body: string): Apply {
  return (view, completion, from, to) => {
    const { state } = view;
    const closed = state.sliceDoc(to, to + 1) === "}";
    const end = closed ? to + 1 : to;
    const start = state.doc.lineAt(from).from;
    if (
      hasOwnEnd(state.sliceDoc(0, start), state.sliceDoc(end)) ||
      // Text after it on the line would end up inside the new environment.
      state.sliceDoc(end, state.doc.lineAt(end).to).trim() !== ""
    ) {
      applyText(`${name}}`)(view, completion, from, end);
      return;
    }
    snippet(`${name}}${body}\n\\end{${name}}`)(view, completion, from, end);
  };
}

function applyText(text: string): Apply {
  return (view, completion, from, to) => {
    view.dispatch({
      ...insertCompletionText(view.state, text, from, to),
      annotations: pickedCompletion.of(completion),
    });
  };
}

/** Replaces a key and steps over the brace after it. */
function applyKey(text: string): Apply {
  return (view, completion, from, to) => {
    applyText(text)(view, completion, from, to);
    const at = view.state.selection.main.head;
    if (view.state.sliceDoc(at, at + 1) === "}")
      view.dispatch({ selection: { anchor: at + 1 } });
  };
}

// --- what is offered -------------------------------------------------------------------

/** `constant` marks commands that are finished once their name is typed. */
const commandType = (args: number) => (args === 0 ? "constant" : "function");

const COMMAND_OPTIONS: readonly Completion[] = LATEX_COMMANDS.map(
  ({ name, args, detail, common }) => ({
    label: `\\${name}`,
    detail,
    type: commandType(args),
    apply: applyCommand(name, args),
    boost: common ? 20 : 0,
  }),
);

function commandOptions(symbols: ProjectSymbols | null): Completion[] {
  if (!symbols?.macros.length) return [...COMMAND_OPTIONS];
  const own = new Set(symbols.macros.map((macro) => `\\${macro.name}`));
  return [
    ...symbols.macros.map(({ name, arguments: args }) => ({
      label: `\\${name}`,
      detail: "this project",
      type: commandType(args),
      apply: applyCommand(name, args),
      boost: 10,
    })),
    ...COMMAND_OPTIONS.filter((option) => !own.has(option.label)),
  ];
}

function environmentOptions(symbols: ProjectSymbols | null): Completion[] {
  const own = (symbols?.environments ?? []).filter(
    (name) => !(name in LATEX_ENVIRONMENTS),
  );
  return [
    ...Object.entries(LATEX_ENVIRONMENTS).map(([name, body], index) => ({
      label: name,
      apply: applyEnvironment(name, body),
      // The everyday ones are listed first.
      boost: index < 6 ? 20 - index : 0,
    })),
    ...own.map((name) => ({
      label: name,
      detail: "this project",
      apply: applyEnvironment(name, "\n\t#{}"),
      boost: 10,
    })),
  ];
}

function endOptions(state: EditorState, lineStart: number): Completion[] {
  const open = openEnvironments(state.sliceDoc(0, lineStart)).reverse();
  return [...new Set(open)].map((name) => ({
    label: name,
    apply: applyKey(name),
  }));
}

function labelOptions(state: EditorState, symbols: ProjectSymbols | null) {
  const options = new Map<string, Completion>();
  for (const { name, context } of symbols?.labels ?? []) {
    options.set(name, {
      label: name,
      detail: context || undefined,
      apply: applyKey(name),
    });
  }
  // Labels written a moment ago, before the file was saved and scanned.
  for (const line of state.doc.iterLines()) {
    if (!line.includes("\\label{")) continue;
    for (const match of line.matchAll(/\\label\{([^{}\\#]+)\}/g)) {
      const name = match[1].trim();
      if (!options.has(name) && !inComment(line.slice(0, match.index)))
        options.set(name, { label: name, apply: applyKey(name) });
    }
  }
  return [...options.values()];
}

function citationOptions(symbols: ProjectSymbols | null): Completion[] {
  return (symbols?.citations ?? []).map(({ key, source, title }) => ({
    label: key,
    detail: [source, title].filter(Boolean).join(" · ") || undefined,
    // Stays inside the braces: another key may follow after a comma.
    apply: applyText(key),
  }));
}

/** Files by the way each command names them: some leave out the extension. */
function fileOptions(command: string, project: CompletionProject) {
  const tex = (path: string) =>
    ["tex", "ltx", "tikz", "pgf"].includes(extension(path)) &&
    path !== project.path;
  const accepts: Record<string, (path: string) => boolean> = {
    input: tex,
    include: tex,
    subfile: tex,
    includegraphics: (path) =>
      ["png", "jpg", "jpeg", "pdf", "eps"].includes(extension(path)),
    includepdf: (path) => extension(path) === "pdf",
    addbibresource: (path) => extension(path) === "bib",
    bibliography: (path) => extension(path) === "bib",
    lstinputlisting: (path) => fileKind(path) !== "image",
  };
  if (!Object.hasOwn(accepts, command)) return null;
  const short =
    command === "bibliography"
      ? /\.bib$/i
      : /^(input|include|subfile)$/.test(command)
        ? /\.tex$/i
        : null;
  return project.files.filter(accepts[command]).map((path) => {
    const name = short ? path.replace(short, "") : path;
    return { label: name, apply: applyKey(name) };
  });
}

const named = (names: readonly string[]): Completion[] =>
  names.map((label) => ({ label, apply: applyKey(label) }));

const REFERENCE =
  /^(?:(?:eq|page|auto|name|sub|[cC]|[vV]|labelc|namec)?ref|[cC]refrange|hyperref)$/;
const CITATION = /^(?:[a-zA-Z]*cite[a-zA-Z]*|bibentry)$/;

function argumentOptions(
  command: string,
  state: EditorState,
  lineStart: number,
  project: CompletionProject,
): Completion[] | null {
  if (command === "begin") return environmentOptions(project.symbols);
  if (command === "end") return endOptions(state, lineStart);
  if (REFERENCE.test(command)) return labelOptions(state, project.symbols);
  if (CITATION.test(command)) return citationOptions(project.symbols);
  if (command === "usepackage" || command === "RequirePackage")
    return named(PACKAGE_NAMES);
  if (command === "documentclass") return named(DOCUMENT_CLASSES);
  return fileOptions(command, project);
}

/** Completes LaTeX at the cursor. `project` is read on every query. */
export function latexSource(
  project: () => CompletionProject,
): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const current = project();
    if (!current.path || !isLatexFile(current.path)) return null;
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    const before = line.text.slice(0, pos - line.from);
    const after = line.text.slice(pos - line.from);
    if (inComment(before)) return null;

    // A backslash that is not itself escaped, as in the line break `\\`.
    const command = /(?:^|[^\\])(?:\\\\)*(\\[a-zA-Z]*)$/.exec(before);
    if (command) {
      const typed = command[1];
      // Wait for a letter, and leave the start of an existing command alone.
      if (!context.explicit && (typed === "\\" || /^[a-zA-Z]/.test(after)))
        return null;
      return {
        from: pos - typed.length,
        options: commandOptions(current.symbols),
        validFor: /^\\[a-zA-Z]*$/,
      };
    }

    const argument = argumentAt(before);
    if (!argument) return null;
    const value = before.slice(argument.start);
    // Lists such as `\cite{one,two}` complete the item at the cursor.
    const item = /[^,]*$/.exec(value)?.[0].trimStart() ?? "";
    if (/[{}\\#]/.test(item)) return null;
    const options = argumentOptions(
      argument.command,
      state,
      line.from,
      current,
    );
    if (!options || options.length === 0) return null;
    // Choosing another key replaces the rest of the one the cursor is in.
    const rest = /^[^{}[\],\\\s]*(?=[}\],])/.exec(after)?.[0] ?? "";
    return {
      from: pos - item.length,
      to: pos + rest.length,
      options,
      validFor: /^[^{}[\],\\]*$/,
    };
  };
}

// --- the extension ---------------------------------------------------------------------

/** Enter after `\centering` typed in full starts a new line; there is nothing to complete. */
function closeIfComplete(view: EditorView): boolean {
  const selected = selectedCompletion(view.state);
  if (selected?.type !== "constant") return false;
  const pos = view.state.selection.main.head;
  const typed = view.state.sliceDoc(
    Math.max(0, pos - selected.label.length),
    pos,
  );
  if (typed === selected.label) closeCompletion(view);
  return false;
}

export function latexCompletion(project: () => CompletionProject): Extension {
  return [
    Prec.highest(
      keymap.of([
        { key: "Enter", run: closeIfComplete },
        { key: "Tab", run: acceptCompletion },
      ]),
    ),
    autocompletion({
      override: [latexSource(project)],
      icons: false,
      maxRenderedOptions: 60,
    }),
  ];
}
