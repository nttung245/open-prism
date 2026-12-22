/** The LaTeX commands and environments offered while typing. */

export type LatexCommand = {
  name: string;
  /** Number of `{…}` arguments to write after it. */
  args: number;
  /** The symbol it prints, or the package it needs. */
  detail?: string;
  /** Everyday commands come before others that match as well. */
  common?: boolean;
};

const words = (text: string) => text.trim().split(/\s+/);

const COMMON = new Set(
  words(`section subsection subsubsection chapter begin end item textbf textit emph label ref
    eqref cite caption includegraphics footnote input include frac centering usepackage`),
);

const NO_ARGUMENT =
  words(`item maketitle tableofcontents listoffigures listoftables appendix
  centering raggedright raggedleft noindent indent newpage clearpage cleardoublepage pagebreak
  newline linebreak hfill vfill hline today par quad qquad smallskip medskip bigskip bfseries
  itshape ttfamily sffamily rmfamily scshape normalfont tiny scriptsize footnotesize small
  normalsize large Large LARGE huge Huge textwidth linewidth columnwidth textheight paperwidth
  baselineskip parindent parskip frontmatter mainmatter backmatter left right displaystyle
  textstyle nonumber notag limits nolimits LaTeX TeX ldots dots cdots vdots ddots`);

const ONE_ARGUMENT =
  words(`documentclass usepackage begin end part chapter section subsection
  subsubsection paragraph subparagraph title author date thanks textbf textit texttt textsc textsf
  textrm textsl emph underline footnote footnotetext caption label ref pageref cite nocite input
  include includeonly bibliography bibliographystyle bibitem mbox pagestyle thispagestyle
  pagenumbering hspace vspace verb index sqrt overline hat tilde bar vec dot ddot widehat widetilde
  overbrace underbrace mathbf mathrm mathit mathsf mathtt mathcal arabic roman Roman alph Alph
  stepcounter newcounter newlength`);

const TWO_ARGUMENTS =
  words(`frac setlength addtolength setcounter addtocounter newcommand
  renewcommand newtheorem parbox stackrel`);

const PACKAGES: Record<string, [one: string, two?: string, none?: string]> = {
  amsmath: [
    "eqref text operatorname boxed substack tag intertext",
    "dfrac tfrac binom overset underset numberwithin",
    "iint iiint implies iff",
  ],
  amssymb: ["mathbb mathfrak"],
  graphicx: ["includegraphics graphicspath", "resizebox scalebox rotatebox"],
  hyperref: ["url autoref nameref hypersetup texorpdfstring", "href"],
  cleveref: ["cref Cref crefrange"],
  natbib: ["citet citep citealt citealp citeauthor citeyear"],
  biblatex: [
    "parencite textcite autocite footcite fullcite addbibresource",
    "",
    "printbibliography",
  ],
  xcolor: ["color", "textcolor colorbox definecolor"],
  booktabs: ["cmidrule", "", "toprule midrule bottomrule"],
  subcaption: ["subcaption subref"],
  listings: ["lstinputlisting lstset"],
  siunitx: ["num unit", "qty"],
  geometry: ["geometry"],
  csquotes: ["enquote"],
  glossaries: ["gls Gls glspl"],
};

const SYMBOLS = `alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ
  vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi ϕ
  varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ
  Omega Ω sum ∑ prod ∏ int ∫ oint ∮ partial ∂ nabla ∇ infty ∞ times × cdot · div ÷ pm ± mp ∓
  leq ≤ geq ≥ neq ≠ approx ≈ equiv ≡ sim ∼ simeq ≃ cong ≅ propto ∝ ll ≪ gg ≫ in ∈ notin ∉
  subset ⊂ subseteq ⊆ supset ⊃ supseteq ⊇ cup ∪ cap ∩ setminus ∖ emptyset ∅ forall ∀ exists ∃
  neg ¬ land ∧ lor ∨ oplus ⊕ otimes ⊗ circ ∘ bullet • star ⋆ ast ∗ perp ⊥ parallel ∥ angle ∠
  to → rightarrow → leftarrow ← Rightarrow ⇒ Leftarrow ⇐ leftrightarrow ↔ Leftrightarrow ⇔
  mapsto ↦ uparrow ↑ downarrow ↓ langle ⟨ rangle ⟩ lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ mid ∣
  dagger † ell ℓ hbar ℏ Re ℜ Im ℑ aleph ℵ`;

const OPERATORS =
  words(`sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln lg exp
  min max sup inf lim limsup liminf det dim ker gcd arg deg Pr hom`);

function build(): LatexCommand[] {
  const commands = new Map<string, LatexCommand>();
  const add = (name: string, args: number, detail?: string) => {
    if (name && !commands.has(name))
      commands.set(name, { name, args, detail, common: COMMON.has(name) });
  };
  for (const [name, [one, two = "", none = ""]] of Object.entries(PACKAGES)) {
    for (const command of words(one)) add(command, 1, name);
    for (const command of words(two)) add(command, 2, name);
    for (const command of words(none)) add(command, 0, name);
  }
  add("multicolumn", 3);
  add("multirow", 3, "multirow");
  for (const name of NO_ARGUMENT) add(name, 0);
  for (const name of ONE_ARGUMENT) add(name, 1);
  for (const name of TWO_ARGUMENTS) add(name, 2);
  const symbols = words(SYMBOLS);
  for (let i = 0; i < symbols.length; i += 2)
    add(symbols[i], 0, symbols[i + 1]);
  for (const name of OPERATORS) add(name, 0);
  return [...commands.values()];
}

export const LATEX_COMMANDS: readonly LatexCommand[] = build();

/**
 * Environments and what goes in them, as CodeMirror snippets: `#{}` is where the cursor stops,
 * and a tab indents one level.
 */
export const LATEX_ENVIRONMENTS: Readonly<Record<string, string>> = {
  figure:
    "[#{htbp}]\n\t\\centering\n\t\\includegraphics[width=#{0.8}\\linewidth]{#{}}\n\t\\caption{#{}}\n\t\\label{fig:#{}}",
  table:
    "[#{htbp}]\n\t\\centering\n\t\\caption{#{}}\n\t\\label{tab:#{}}\n\t\\begin{tabular}{#{lll}}\n\t\t#{}\n\t\\end{tabular}",
  itemize: "\n\t\\item #{}",
  enumerate: "\n\t\\item #{}",
  description: "\n\t\\item[#{}] #{}",
  equation: "\n\t#{}\n\t\\label{eq:#{}}",
  tabular: "{#{lll}}\n\t#{}",
  tabularx: "{#{\\linewidth}}{#{lXX}}\n\t#{}",
  longtable: "{#{lll}}\n\t#{}",
  minipage: "{#{0.48}\\linewidth}\n\t#{}",
  subfigure: "{#{0.48}\\linewidth}\n\t\\centering\n\t#{}\n\t\\caption{#{}}",
  thebibliography: "{#{1:99}}\n\t\\bibitem{#{}} #{}",
  multicols: "{#{1:2}}\n\t#{}",
  frame: "{#{}}\n\t#{}",
  minted: "{#{python}}\n#{}",
  ...Object.fromEntries(
    words(`document abstract center flushleft flushright quote quotation equation* align align*
      gather gather* multline multline* split aligned cases matrix pmatrix bmatrix vmatrix array
      theorem lemma proof definition corollary proposition example remark algorithm algorithmic
      verbatim lstlisting titlepage appendices figure* table* landscape tikzpicture
      columns`).map((name) => [name, "\n\t#{}"]),
  ),
};

export const PACKAGE_NAMES: readonly string[] =
  words(`amsmath amssymb amsthm mathtools graphicx
  hyperref cleveref xcolor geometry booktabs multirow tabularx longtable array caption subcaption
  float wrapfig enumitem listings minted algorithm algpseudocode algorithm2e tikz pgfplots siunitx
  babel polyglossia fontspec inputenc fontenc vntex biblatex natbib csquotes url microtype setspace
  fancyhdr titlesec tocloft parskip lipsum pdfpages glossaries acronym appendix footmisc soul ulem
  xspace xparse etoolbox lmodern newtxtext newtxmath bm physics makecell colortbl threeparttable
  rotating pdflscape multicol nomencl todonotes`);

export const DOCUMENT_CLASSES: readonly string[] =
  words(`article report book letter beamer memoir
  standalone scrartcl scrreprt scrbook IEEEtran acmart llncs elsarticle extarticle extreport`);
