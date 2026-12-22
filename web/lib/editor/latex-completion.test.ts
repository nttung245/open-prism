import {
  type Completion,
  CompletionContext,
  type CompletionResult,
  closeBrackets,
} from "@codemirror/autocomplete";
import {
  EditorState,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { ProjectSymbols } from "@/lib/api/types/ProjectSymbols";
import { LATEX_COMMANDS, LATEX_ENVIRONMENTS } from "./latex-commands";
import {
  argumentAt,
  type CompletionProject,
  hasOwnEnd,
  inComment,
  latexSource,
  openEnvironments,
} from "./latex-completion";

const symbols: ProjectSymbols = {
  outline: [],
  labels: [
    { name: "sec:intro", context: "Giới thiệu", file: "main.tex" },
    { name: "fig:one", context: "", file: "ch/one.tex" },
  ],
  citations: [
    { key: "le2026", source: "Lê, 2026", title: "Tri thức" },
    { key: "web", source: "", title: "" },
  ],
  macros: [
    { name: "stuname", arguments: 1 },
    { name: "frac", arguments: 0 },
  ],
  environments: ["dinhly", "figure"],
};
const project: CompletionProject = {
  path: "main.tex",
  files: ["main.tex", "ch/one.tex", "img/a b.png", "img/c.pdf", "refs.bib"],
  symbols,
};

/** `|` in `doc` is the cursor. */
function setup(doc: string) {
  const pos = doc.indexOf("|");
  const state = EditorState.create({
    doc: doc.slice(0, pos) + doc.slice(pos + 1),
    selection: { anchor: pos },
    extensions: [closeBrackets()],
  });
  return { state, pos };
}

function complete(
  doc: string,
  options: Partial<CompletionProject> = {},
  explicit = false,
) {
  const { state, pos } = setup(doc);
  const source = latexSource(() => ({ ...project, ...options }));
  return source(
    new CompletionContext(state, pos, explicit),
  ) as CompletionResult | null;
}

const labels = (result: CompletionResult | null) =>
  result?.options.map((option) => option.label) ?? null;

/** The document after choosing `label`, with `|` at the cursor. */
function choose(doc: string, label: string): string {
  const { state } = setup(doc);
  const result = complete(doc, {}, true);
  const option = result?.options.find((o) => o.label === label);
  if (!result || !option) throw new Error(`${label} is not offered`);
  const view = {
    state,
    dispatch(...specs: Array<Transaction | TransactionSpec>) {
      for (const spec of specs) {
        this.state =
          "newDoc" in spec
            ? (spec as Transaction).state
            : this.state.update(spec as TransactionSpec).state;
      }
    },
  };
  const apply = option.apply as Exclude<
    Completion["apply"],
    string | undefined
  >;
  apply(
    view as unknown as EditorView,
    option,
    result.from,
    result.to ?? state.selection.main.head,
  );
  const text = view.state.doc.toString();
  const at = view.state.selection.main.head;
  return `${text.slice(0, at)}|${text.slice(at)}`;
}

describe("reading the text before the cursor", () => {
  it("knows comments from escaped percent signs", () => {
    expect(inComment("% \\ref{")).toBe(true);
    expect(inComment("a % b")).toBe(true);
    expect(inComment("100\\% \\ref{")).toBe(false);
    expect(inComment("\\\\% note")).toBe(true);
  });

  it("finds the command whose argument is open", () => {
    expect(argumentAt("\\ref{fig")).toEqual({ command: "ref", start: 5 });
    expect(argumentAt("\\includegraphics[width=1cm]{a")).toEqual({
      command: "includegraphics",
      start: 28,
    });
    expect(argumentAt("\\caption{See \\ref{")?.command).toBe("ref");
    expect(argumentAt("\\caption{See \\ref{a} and")?.command).toBe("caption");
    expect(argumentAt("\\hyperref[sec")).toEqual({
      command: "hyperref",
      start: 10,
    });
    expect(argumentAt("\\ref{a} b")).toBeNull();
    expect(argumentAt("{\\bfseries ")).toBeNull();
    expect(argumentAt("\\{")).toBeNull();
  });

  it("tracks open environments", () => {
    const text =
      "\\begin{document}\n\\begin{itemize}\n% \\begin{center}\n\\begin{quote}\\end{quote}\n";
    expect(openEnvironments(text)).toEqual(["document", "itemize"]);
    expect(hasOwnEnd("\\begin{document}\n", "\n\\end{document}")).toBe(false);
    expect(
      hasOwnEnd("\\begin{document}\n", "\n\\end{center}\n\\end{document}"),
    ).toBe(true);
  });
});

describe("what is offered", () => {
  it("offers commands after a backslash and a letter", () => {
    const result = complete("Text \\se|");
    expect(result?.from).toBe(5);
    expect(labels(result)).toContain("\\section");
    expect(labels(complete("\\|"))).toBeNull();
    expect(labels(complete("\\|", {}, true))).toContain("\\alpha");
  });

  it("stays out of the way", () => {
    for (const doc of [
      "plain te|",
      "line \\\\ne|",
      "% \\se|",
      "\\se|ction{A}",
      "\\section{A ti|",
      "\\textbf{|",
      "\\ref{fig:#|",
    ])
      expect(labels(complete(doc)), doc).toBeNull();
    expect(complete("\\se|", { path: "notes.md" })).toBeNull();
    expect(complete("\\se|", { path: null })).toBeNull();
  });

  it("puts the project's own macros in place of the built-in ones", () => {
    const names = labels(complete("\\s|")) ?? [];
    expect(names).toContain("\\stuname");
    expect(names.filter((name) => name === "\\frac")).toHaveLength(1);
  });

  it("offers the project's labels, with unsaved ones of the open file", () => {
    const result = complete(
      "\\label{eq:new} % \\label{old}\n\\label{sec:intro}\nSee \\autoref{|}",
    );
    expect(labels(result)).toEqual(["sec:intro", "fig:one", "eq:new"]);
    expect(result?.options[0].detail).toBe("Giới thiệu");
    expect(labels(complete("\\hyperref[|"))).toContain("fig:one");
  });

  it("offers only citation keys that exist, one per item of a list", () => {
    const result = complete("\\parencite[p.~2]{web, le|}");
    expect(labels(result)).toEqual(["le2026", "web"]);
    expect(result?.options[0].detail).toBe("Lê, 2026 · Tri thức");
    expect(result?.from).toBe("\\parencite[p.~2]{web, ".length);
    expect(complete("\\cite{|}", { symbols: null })).toBeNull();
  });

  it("offers files the way each command names them", () => {
    expect(labels(complete("\\input{|}"))).toEqual(["ch/one"]);
    expect(labels(complete("\\includegraphics[width=1cm]{|}"))).toEqual([
      "img/a b.png",
      "img/c.pdf",
    ]);
    expect(labels(complete("\\addbibresource{|}"))).toEqual(["refs.bib"]);
    expect(labels(complete("\\bibliography{|}"))).toEqual(["refs"]);
  });

  it("offers environments, and for \\end the innermost open one first", () => {
    const names = labels(complete("\\begin{|}")) ?? [];
    expect(names.slice(0, 2)).toEqual(["figure", "table"]);
    expect(names.filter((name) => name === "figure")).toHaveLength(1);
    expect(names).toContain("dinhly");
    expect(
      labels(complete("\\begin{document}\n\\begin{itemize}\n\\end{|}")),
    ).toEqual(["itemize", "document"]);
  });
});

describe("choosing a completion", () => {
  it("opens the arguments of a command", () => {
    expect(choose("\\sec|", "\\section")).toBe("\\section{|}");
    expect(choose("\\sec|x", "\\section")).toBe("\\section{|}x");
    expect(choose("\\cen|", "\\centering")).toBe("\\centering|");
    expect(choose("\\hre|", "\\href")).toBe("\\href{|}{}");
    // The arguments are already there.
    expect(choose("\\sec|{A}", "\\section")).toBe("\\section|{A}");
  });

  it("writes an environment with its end", () => {
    expect(choose("  \\begin{|}", "itemize")).toBe(
      "  \\begin{itemize}\n    \\item |\n  \\end{itemize}",
    );
    expect(
      choose("\\begin{document}\n\\begin{cen|\n\\end{document}", "center"),
    ).toBe(
      "\\begin{document}\n\\begin{center}\n  |\n\\end{center}\n\\end{document}",
    );
  });

  it("only renames an environment that has its end", () => {
    expect(choose("\\begin{|}\nx\n\\end{center}", "center")).toBe(
      "\\begin{center}|\nx\n\\end{center}",
    );
  });

  it("replaces the whole key and leaves the braces", () => {
    expect(choose("\\ref{fig:|old} x", "fig:one")).toBe("\\ref{fig:one}| x");
    expect(choose("\\ref{|", "fig:one")).toBe("\\ref{fig:one|");
    expect(choose("\\cite{web,|}", "le2026")).toBe("\\cite{web,le2026|}");
  });
});

describe("the command list", () => {
  it("has well-formed, unique names", () => {
    const names = LATEX_COMMANDS.map((command) => command.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-zA-Z]+$/);
    expect(LATEX_COMMANDS).toContainEqual(
      expect.objectContaining({ name: "alpha", args: 0, detail: "α" }),
    );
    expect(LATEX_COMMANDS).toContainEqual(
      expect.objectContaining({ name: "to", detail: "→" }),
    );
  });

  it("writes every environment without leftover snippet marks", () => {
    for (const name of Object.keys(LATEX_ENVIRONMENTS)) {
      const text = choose("\\begin{|}", name);
      expect(text, name).toMatch(/\\end\{[^}]+\}$/);
      expect(text, name).not.toMatch(/[#$]\{/);
    }
    expect(choose("\\begin{|}", "thebibliography")).toContain("{99|}");
    expect(choose("\\begin{|}", "multicols")).toContain("{2|}");
  });
});
