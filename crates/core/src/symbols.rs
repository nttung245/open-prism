//! Names a LaTeX project defines: its headings, labels, citation keys, macros and environments.
//!
//! This is a scan of the source, not a TeX run: it follows `\input` and `\include` from the main
//! file, skips comments and verbatim text, and ignores what macros would expand to. That is
//! enough for the outline and for completion, and it works while the project does not compile.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde::Serialize;
use ts_rs::TS;

use crate::files::{self, EntryKind, FileError};
use crate::numbering::Numbering;
use crate::paths::RelPath;

/// Larger files are data or generated code, not something written by hand.
const MAX_SCANNED_BYTES: u64 = 2 * 1024 * 1024;
/// Longest argument read as a title, a key or a macro body.
const MAX_ARGUMENT: usize = 20_000;

/// A sectioning command, in document order.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Heading {
    pub title: String,
    /// As in the last PDF, such as `4.3` or `A`; `None` when the PDF shows none, or when the
    /// heading is newer.
    pub number: Option<String>,
    /// 0 for `\part`, 1 for `\chapter`, 2 for `\section`, down to 4 for `\subsubsection`.
    pub level: u8,
    pub file: String,
    /// 1-based.
    pub line: u32,
    /// Written with a star, which leaves out the number.
    #[serde(skip)]
    #[ts(skip)]
    pub(crate) starred: bool,
}

/// The target of a `\ref`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LabelSymbol {
    pub name: String,
    /// The caption or heading the label belongs to; may be empty.
    pub context: String,
    pub file: String,
}

/// The target of a `\cite`: a `.bib` entry or a `\bibitem`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CitationSymbol {
    pub key: String,
    /// Author and year as written in the entry; may be empty.
    pub source: String,
    /// May be empty.
    pub title: String,
}

/// A command the project defines, without its backslash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MacroSymbol {
    pub name: String,
    /// Number of `{…}` arguments to write after it.
    pub arguments: u8,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectSymbols {
    /// Headings of the main file and of the files it includes.
    pub outline: Vec<Heading>,
    pub labels: Vec<LabelSymbol>,
    pub citations: Vec<CitationSymbol>,
    pub macros: Vec<MacroSymbol>,
    pub environments: Vec<String>,
}

/// Scans the project below `root`. Files that cannot be read as text are left out. `numbering`
/// is that of the last PDF.
pub fn scan(
    root: &Path,
    main_file: &str,
    numbering: &Numbering,
) -> Result<ProjectSymbols, FileError> {
    let mut sources = BTreeMap::new();
    let mut symbols = ProjectSymbols::default();
    for entry in files::list_tree(root)? {
        if entry.kind != EntryKind::File || entry.size > MAX_SCANNED_BYTES {
            continue;
        }
        let extension = entry
            .path
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase());
        let Some(extension @ ("tex" | "ltx" | "latex" | "sty" | "cls" | "bib")) =
            extension.as_deref()
        else {
            continue;
        };
        let Ok(rel) = RelPath::parse(&entry.path) else {
            continue;
        };
        // The file may be deleted or replaced while the project is scanned.
        let Ok((bytes, _)) = files::read(root, &rel) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        if extension == "bib" {
            symbols.citations.extend(bib_entries(&text));
            continue;
        }
        let mut source = scan_source(&text, numbering);
        symbols.macros.append(&mut source.macros);
        symbols.environments.append(&mut source.environments);
        // Classes and packages format headings and labels; they do not contain the document's.
        if !matches!(extension, "sty" | "cls") {
            sources.insert(entry.path, source);
        }
    }

    // The document's own order first, then labels and entries of files it does not include.
    let mut included = HashSet::new();
    collect(main_file, &mut sources, &mut included, &mut symbols);
    numbering.assign(&mut symbols.outline);
    for (path, source) in sources {
        for event in source.events {
            symbols.add(&path, event, false);
        }
    }

    let mut seen = HashSet::new();
    symbols.labels.retain(|l| seen.insert(l.name.clone()));
    seen.clear();
    symbols.citations.retain(|c| seen.insert(c.key.clone()));
    symbols.macros.sort_by(|a, b| a.name.cmp(&b.name));
    symbols.macros.dedup_by(|a, b| a.name == b.name);
    symbols.environments.sort();
    symbols.environments.dedup();
    Ok(symbols)
}

impl ProjectSymbols {
    fn add(&mut self, file: &str, event: Event, in_document: bool) {
        match event {
            Event::Heading {
                title,
                level,
                starred,
                line,
            } if in_document => self.outline.push(Heading {
                title,
                number: None,
                level,
                file: file.to_owned(),
                line,
                starred,
            }),
            Event::Label { name, context } => self.labels.push(LabelSymbol {
                name,
                context,
                file: file.to_owned(),
            }),
            Event::Citation(citation) => self.citations.push(citation),
            Event::Heading { .. } | Event::Include(_) => {}
        }
    }
}

/// Adds `path` and, where it includes them, other files. Each file counts once.
fn collect(
    path: &str,
    sources: &mut BTreeMap<String, Source>,
    included: &mut HashSet<String>,
    symbols: &mut ProjectSymbols,
) {
    if !included.insert(path.to_owned()) {
        return;
    }
    // Removed, so what remains afterwards is what the document does not include.
    let Some(source) = sources.remove(path) else {
        return;
    };
    for event in source.events {
        if let Event::Include(target) = &event {
            let target = normalize(target);
            let with_extension = format!("{target}.tex");
            // TeX tries the name with `.tex` first.
            if sources.contains_key(&with_extension) {
                collect(&with_extension, sources, included, symbols);
            } else {
                collect(&target, sources, included, symbols);
            }
        } else {
            symbols.add(path, event, true);
        }
    }
}

/// `./chapters//one` → `chapters/one`. TeX runs in the project's root folder.
fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.trim().trim_matches('"').split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

#[derive(Debug, PartialEq, Eq)]
enum Event {
    Heading {
        title: String,
        level: u8,
        starred: bool,
        line: u32,
    },
    Label {
        name: String,
        context: String,
    },
    Citation(CitationSymbol),
    Include(String),
}

#[derive(Debug, Default)]
struct Source {
    events: Vec<Event>,
    macros: Vec<MacroSymbol>,
    environments: Vec<String>,
}

fn scan_source(text: &str, numbering: &Numbering) -> Source {
    let mut source = Source::default();
    let mut heading = String::new();
    let mut caption = String::new();
    let mut cursor = Cursor::new(text);
    while let Some(name) = cursor.next_command() {
        let line = cursor.line;
        // Arguments are read ahead of the cursor: a title may contain a label.
        let mut args = cursor.clone();
        match name {
            "part" | "chapter" | "addchap" | "section" | "addsec" | "subsection"
            | "subsubsection" => {
                let starred = args.star() || name.starts_with("add");
                let short = args.optional();
                let Some(long) = args.group() else { continue };
                let title = plain_text(
                    short.filter(|s| !s.contains('=')).unwrap_or(long),
                    numbering,
                );
                heading.clone_from(&title);
                caption.clear();
                source.events.push(Event::Heading {
                    title,
                    level: heading_level(name.trim_start_matches("add")).unwrap_or(4),
                    starred,
                    line,
                });
            }
            "caption" | "captionof" => {
                if name == "captionof" {
                    args.group();
                }
                args.star();
                let short = args.optional();
                if let Some(long) = args.group() {
                    caption = plain_text(short.unwrap_or(long), numbering);
                }
            }
            "label" => {
                if let Some(name) = args.group().and_then(key) {
                    let context = if caption.is_empty() {
                        &heading
                    } else {
                        &caption
                    };
                    source.events.push(Event::Label {
                        name,
                        context: context.clone(),
                    });
                }
            }
            "bibitem" => {
                args.optional();
                if let Some(key) = args.group().and_then(key) {
                    let title = args
                        .paragraph()
                        .map(|text| plain_text(text, numbering))
                        .unwrap_or_default();
                    source.events.push(Event::Citation(CitationSymbol {
                        key,
                        source: String::new(),
                        title,
                    }));
                }
            }
            "input" | "include" | "subfile" => {
                if let Some(path) = args.group() {
                    source.events.push(Event::Include(path.to_owned()));
                }
            }
            "import" | "subimport" => {
                if let (Some(dir), Some(file)) = (args.group(), args.group()) {
                    source.events.push(Event::Include(format!("{dir}/{file}")));
                }
            }
            "begin" => {
                if let Some(
                    env @ ("verbatim" | "verbatim*" | "Verbatim" | "lstlisting" | "minted"
                    | "comment"),
                ) = args.group()
                {
                    args.skip_past(&format!("\\end{{{env}}}"));
                    cursor = args;
                }
            }
            "end" => match args.group() {
                Some("document") => break,
                Some(
                    "figure" | "figure*" | "table" | "table*" | "longtable" | "algorithm"
                    | "wrapfigure" | "subfigure",
                ) => caption.clear(),
                _ => {}
            },
            "verb" | "lstinline" | "url" | "path" => {
                args.star();
                args.delimited();
                cursor = args;
            }
            "newcommand"
            | "renewcommand"
            | "providecommand"
            | "DeclareRobustCommand"
            | "newrobustcmd" => {
                args.star();
                let name = args.macro_name();
                let count = args.optional().and_then(|n| n.trim().parse::<u8>().ok());
                // An optional first argument is not one of the braces.
                let optional = args.optional().is_some();
                args.group();
                cursor = args;
                source.define(name, count.unwrap_or(0).saturating_sub(optional.into()));
            }
            "NewDocumentCommand"
            | "RenewDocumentCommand"
            | "ProvideDocumentCommand"
            | "DeclareDocumentCommand" => {
                let name = args.macro_name();
                let spec = args.group().unwrap_or_default();
                args.group();
                cursor = args;
                source.define(name, spec.matches('m').count().min(9) as u8);
            }
            "DeclareMathOperator" | "DeclarePairedDelimiter" => {
                // A paired delimiter takes the text it surrounds; an operator takes nothing.
                let arguments = u8::from(name == "DeclarePairedDelimiter");
                args.star();
                let name = args.macro_name();
                args.group();
                cursor = args;
                source.define(name, arguments);
            }
            "def" | "gdef" | "edef" => {
                let name = args.macro_name();
                let parameters = args.until_brace();
                args.group();
                cursor = args;
                source.define(name, parameters.matches('#').count().min(9) as u8);
            }
            "newenvironment"
            | "renewenvironment"
            | "NewDocumentEnvironment"
            | "newtheorem"
            | "newtcolorbox"
            | "newfloat" => {
                args.star();
                if let Some(name) = args.group().and_then(key) {
                    source.environments.push(name);
                }
                // The begin and end code may contain commands that look like content.
                if name.ends_with("nvironment") {
                    while args.optional().is_some() {}
                    if name == "NewDocumentEnvironment" {
                        args.group();
                    }
                    args.group();
                    args.group();
                    cursor = args;
                }
            }
            _ => {}
        }
    }
    source
}

/// The level of `\part`, `\chapter`, … as in [`Heading::level`]. KOMA-Script's `\addchap` and
/// `\addsec` are `chap` and `sec` here.
pub(crate) fn heading_level(command: &str) -> Option<u8> {
    Some(match command {
        "part" => 0,
        "chapter" | "chap" => 1,
        "section" | "sec" => 2,
        "subsection" => 3,
        "subsubsection" => 4,
        _ => return None,
    })
}

impl Source {
    /// Records a macro. Names with `@` are internal to a class or package.
    fn define(&mut self, name: Option<&str>, arguments: u8) {
        if let Some(name) = name.filter(|name| !name.contains('@')) {
            self.macros.push(MacroSymbol {
                name: name.to_owned(),
                arguments,
            });
        }
    }
}

/// A label or citation key; `None` for one built by a macro, such as `sec:#1`.
fn key(text: &str) -> Option<String> {
    let key = text.trim();
    (!key.is_empty() && !key.contains(['#', '\\', '{', '\n'])).then(|| key.to_owned())
}

/// A position in LaTeX source. Everything it slices at is ASCII, so slices stay valid UTF-8.
#[derive(Clone)]
pub(crate) struct Cursor<'a> {
    text: &'a str,
    at: usize,
    line: u32,
}

impl<'a> Cursor<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        Self {
            text,
            at: 0,
            line: 1,
        }
    }

    pub(crate) fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    /// What is left to read.
    pub(crate) fn rest(&self) -> &'a str {
        self.text.get(self.at..).unwrap_or_default()
    }

    fn bump(&mut self) {
        if self.peek() == Some(b'\n') {
            self.line += 1;
        }
        self.at += 1;
    }

    fn skip_comment(&mut self) {
        while self.peek().is_some_and(|byte| byte != b'\n') {
            self.bump();
        }
    }

    /// Moves past the next `\name` outside comments and returns the name.
    pub(crate) fn next_command(&mut self) -> Option<&'a str> {
        loop {
            match self.peek()? {
                b'%' => self.skip_comment(),
                b'\\' => {
                    self.bump();
                    let start = self.at;
                    while self
                        .peek()
                        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'@')
                    {
                        self.bump();
                    }
                    if self.at > start {
                        return Some(&self.text[start..self.at]);
                    }
                    // `\%`, `\\`: the escaped character has no meaning of its own.
                    self.bump();
                }
                _ => self.bump(),
            }
        }
    }

    /// Spaces, comments and at most one line end, as TeX skips before an argument.
    pub(crate) fn skip_space(&mut self) {
        let mut lines = 0;
        while let Some(byte) = self.peek() {
            match byte {
                b'\n' if lines == 1 => return,
                b'\n' => lines += 1,
                b'%' => {
                    self.skip_comment();
                    // The line end belongs to the comment.
                    if self.peek().is_none() {
                        return;
                    }
                }
                b' ' | b'\t' | b'\r' => {}
                _ => return,
            }
            self.bump();
        }
    }

    fn star(&mut self) -> bool {
        let star = self.peek() == Some(b'*');
        if star {
            self.bump();
        }
        star
    }

    pub(crate) fn group(&mut self) -> Option<&'a str> {
        self.balanced(b'{', b'}')
    }

    fn optional(&mut self) -> Option<&'a str> {
        self.balanced(b'[', b']')
    }

    /// The text between `open` and its matching `close`. Stays in place when there is none.
    fn balanced(&mut self, open: u8, close: u8) -> Option<&'a str> {
        let mut ahead = self.clone();
        ahead.skip_space();
        if ahead.peek() != Some(open) {
            return None;
        }
        ahead.bump();
        let start = ahead.at;
        let mut braces = 0_usize;
        while let Some(byte) = ahead.peek() {
            if ahead.at - start > MAX_ARGUMENT {
                return None;
            }
            if byte == close && braces == 0 {
                let inner = &self.text[start..ahead.at];
                ahead.bump();
                *self = ahead;
                return Some(inner);
            }
            match byte {
                b'\\' => ahead.bump(),
                b'%' => {
                    ahead.skip_comment();
                    continue;
                }
                b'{' => braces += 1,
                b'}' => braces = braces.checked_sub(1)?,
                _ => {}
            }
            if ahead.peek().is_some() {
                ahead.bump();
            }
        }
        None
    }

    /// The name in `{\name}` or `\name`.
    fn macro_name(&mut self) -> Option<&'a str> {
        if let Some(group) = self.group() {
            return Cursor::new(group).next_command();
        }
        self.skip_space();
        (self.peek() == Some(b'\\'))
            .then(|| self.next_command())
            .flatten()
    }

    fn until_brace(&mut self) -> &'a str {
        let start = self.at;
        while self.peek().is_some_and(|b| b != b'{' && b != b'\n') {
            self.bump();
        }
        &self.text[start..self.at]
    }

    /// Text up to the next blank line, command `\bibitem` or `\end`.
    fn paragraph(&mut self) -> Option<&'a str> {
        let rest = &self.text[self.at..];
        let end = ["\n\n", "\\bibitem", "\\end{"]
            .iter()
            .filter_map(|stop| rest.find(stop))
            .min()
            .unwrap_or(rest.len());
        (end <= MAX_ARGUMENT).then(|| &rest[..end])
    }

    /// `\verb|…|` or `\url{…}`.
    fn delimited(&mut self) {
        while self.optional().is_some() {}
        if self.group().is_some() {
            return;
        }
        let Some(delimiter) = self.peek().filter(u8::is_ascii_punctuation) else {
            return;
        };
        let mut ahead = self.clone();
        ahead.bump();
        while let Some(byte) = ahead.peek().filter(|byte| *byte != b'\n') {
            ahead.bump();
            if byte == delimiter {
                *self = ahead;
                return;
            }
        }
    }

    /// Moves past `stop`, or to the end of the text.
    fn skip_past(&mut self, stop: &str) {
        let end = self.text[self.at..]
            .find(stop)
            .map_or(self.text.len(), |found| self.at + found + stop.len());
        while self.at < end {
            self.bump();
        }
    }
}

/// A title as a reader sees it: without formatting commands, labels and notes, and with the
/// numbers `\ref` prints.
pub(crate) fn plain_text(latex: &str, numbering: &Numbering) -> String {
    let mut out = String::new();
    plain_into(latex, numbering, &mut out);
    let mut text = String::with_capacity(out.len());
    for word in out.split_whitespace() {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(word);
    }
    text
}

fn plain_into(latex: &str, numbering: &Numbering, out: &mut String) {
    let mut cursor = Cursor::new(latex);
    let mut copied = 0;
    while let Some(byte) = cursor.peek() {
        if !matches!(byte, b'\\' | b'{' | b'}' | b'~' | b'%' | b'$') {
            cursor.bump();
            continue;
        }
        out.push_str(&latex[copied..cursor.at]);
        cursor.bump();
        match byte {
            b'~' => out.push(' '),
            b'%' => cursor.skip_comment(),
            b'$' => {
                // Formulas are kept as written: dropping their commands would change them.
                let end = latex[cursor.at..].find('$').map(|i| cursor.at + i);
                if let Some(end) = end {
                    out.push_str(&latex[cursor.at..end]);
                    cursor.at = end + 1;
                }
            }
            b'\\' => {
                let mut named = cursor.clone();
                named.at -= 1;
                match cursor.peek() {
                    Some(b) if b.is_ascii_alphabetic() => {
                        let name = named.next_command().unwrap_or_default();
                        cursor = named;
                        command_text(name, &mut cursor, numbering, out);
                    }
                    Some(b'&' | b'%' | b'$' | b'#' | b'_' | b'{' | b'}') => {
                        out.push_str(&latex[cursor.at..=cursor.at]);
                        cursor.at += 1;
                    }
                    // `\\`, `\,` and `\ ` separate words; accents fall back to the bare letter.
                    Some(b'\\' | b',' | b' ' | b';' | b':') => {
                        out.push(' ');
                        cursor.at += 1;
                    }
                    Some(b) if b.is_ascii() => cursor.at += 1,
                    _ => {}
                }
            }
            _ => {}
        }
        copied = cursor.at;
    }
    out.push_str(&latex[copied..]);
}

fn command_text(name: &str, cursor: &mut Cursor<'_>, numbering: &Numbering, out: &mut String) {
    // The space after a command name belongs to the command.
    while cursor.peek() == Some(b' ') {
        cursor.bump();
    }
    match name {
        "label" | "footnote" | "footnotemark" | "thanks" | "index" | "cite" | "vspace"
        | "hspace" | "fontsize" | "color" => {
            cursor.star();
            while cursor.optional().is_some() || cursor.group().is_some() {}
        }
        "texorpdfstring" => {
            cursor.group();
            if let Some(plain) = cursor.group() {
                plain_into(plain, numbering, out);
            }
        }
        "ref" | "eqref" | "autoref" | "cref" | "Cref" => {
            cursor.star();
            let mut target = cursor.clone();
            // Without a number yet, the label itself says more than nothing.
            if let Some(number) = target.group().and_then(|label| numbering.label(label)) {
                out.push_str(number);
                *cursor = target;
            }
        }
        "textcolor" | "href" => {
            cursor.optional();
            cursor.group();
        }
        "LaTeX" | "TeX" | "BibTeX" => out.push_str(name),
        "ldots" | "dots" => out.push('…'),
        "quad" | "qquad" | "newline" | "linebreak" => out.push(' '),
        _ => {}
    }
}

/// Entries of a BibTeX file, in order.
fn bib_entries(text: &str) -> Vec<CitationSymbol> {
    let mut entries = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find('@') {
        rest = &rest[at + 1..];
        let name_end = rest
            .find(|ch: char| !ch.is_ascii_alphabetic())
            .unwrap_or(rest.len());
        let kind = rest[..name_end].to_ascii_lowercase();
        let after = rest[name_end..].trim_start();
        if kind.is_empty()
            || !after.starts_with(['{', '('])
            || matches!(kind.as_str(), "comment" | "string" | "preamble")
        {
            continue;
        }
        let body = &after[1..];
        let Some(comma) = body.find([',', '}', ')', '\n']) else {
            break;
        };
        let Some(key) = key(&body[..comma]) else {
            continue;
        };
        // An entry ends where the next one starts, which also survives unbalanced braces.
        let end = body.find("\n@").unwrap_or(body.len());
        let fields = body.get(comma + 1..end).unwrap_or_default();
        rest = &body[end..];
        let authors = bib_field(fields, "author")
            .or_else(|| bib_field(fields, "editor"))
            .unwrap_or_default();
        let year = bib_field(fields, "year")
            .or_else(|| bib_field(fields, "date"))
            .unwrap_or_default();
        let year: String = year.chars().take(4).collect();
        let source = [short_authors(&authors), year]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        entries.push(CitationSymbol {
            key,
            source,
            title: bib_field(fields, "title").unwrap_or_default(),
        });
    }
    entries
}

/// The value of `name = {…}`, `name = "…"` or `name = 2026`.
fn bib_field(fields: &str, name: &str) -> Option<String> {
    let mut depth = 0_usize;
    let mut start = true;
    for (at, ch) in fields.char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ',' | '\n' if depth == 0 => start = true,
            ch if ch.is_whitespace() => {}
            _ if start && depth == 0 => {
                start = false;
                let field = &fields[at..];
                let Some(value) = field
                    .get(..name.len())
                    .filter(|found| found.eq_ignore_ascii_case(name))
                    .and_then(|_| field[name.len()..].trim_start().strip_prefix('='))
                else {
                    continue;
                };
                let value = value.trim_start();
                let mut cursor = Cursor::new(value);
                let value = if let Some(group) = cursor.group() {
                    group
                } else if let Some(quoted) = value.strip_prefix('"') {
                    &quoted[..quoted.find('"')?]
                } else {
                    &value[..value.find([',', '\n', '}']).unwrap_or(value.len())]
                };
                return Some(plain_text(value, &Numbering::default()));
            }
            _ => {}
        }
    }
    None
}

/// `Lê, Kim Hùng and Smith, Jo and …` → `Lê et al.`
fn short_authors(authors: &str) -> String {
    let mut people = authors.split(" and ").map(str::trim);
    let family = |person: &str| match person.split_once(',') {
        Some((family, _)) => family.trim().to_owned(),
        None => person
            .rsplit_once(' ')
            .map_or(person, |(_, family)| family)
            .to_owned(),
    };
    let first = people.next().map(family).unwrap_or_default();
    match (people.next(), people.next()) {
        (None, _) => first,
        (Some(second), None) if second != "others" => format!("{first} & {}", family(second)),
        _ => format!("{first} et al."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(files: &[(&str, &str)]) -> ProjectSymbols {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = dir.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        scan(dir.path(), "main.tex", &Numbering::default()).unwrap()
    }

    fn outline(symbols: &ProjectSymbols) -> Vec<(u8, &str, &str, u32)> {
        symbols
            .outline
            .iter()
            .map(|h| (h.level, h.title.as_str(), h.file.as_str(), h.line))
            .collect()
    }

    #[test]
    fn the_outline_follows_the_document_and_not_the_folder() {
        let symbols = project(&[
            (
                "main.tex",
                "\\documentclass{report}\n\\begin{document}\n\\include{chapters/two}\n% \\include{chapters/old}\n\\input{./chapters/one.tex}\n\\section{End}\n\\end{document}\n\\section{After}\n",
            ),
            ("chapters/one.tex", "\\chapter{One}\n"),
            ("chapters/two.tex", "\n\\chapter*{Two}\n\\input{main}\n"),
            ("chapters/old.tex", "\\chapter{Old}\\label{ch:old}\n"),
        ]);
        assert_eq!(
            outline(&symbols),
            [
                (1, "Two", "chapters/two.tex", 2),
                (1, "One", "chapters/one.tex", 1),
                (2, "End", "main.tex", 6),
            ]
        );
        // A chapter left out of the document can still be referred to while it is written.
        assert_eq!(symbols.labels[0].name, "ch:old");
    }

    #[test]
    fn headings_carry_the_numbers_of_the_last_pdf() {
        let dir = tempfile::tempdir().unwrap();
        let (root, build) = (dir.path().join("project"), dir.path().join("build"));
        for folder in [&root, &build] {
            std::fs::create_dir(folder).unwrap();
        }
        std::fs::write(
            root.join("main.tex"),
            "\\chapter*{Tóm tắt}\n\\addsec{Thêm}\n\\chapter{Một}\\label{ch:one}\n\\section{Mới}\n\\section{Từ Chương~\\ref{ch:one} đến \\ref*{sec:new}}\n",
        )
        .unwrap();
        std::fs::write(
            build.join("main.aux"),
            "\\@writefile{toc}{\\contentsline {chapter}{\\numberline {1}Một}{1}{chapter.1}}\n\\newlabel{ch:one}{{1}{1}{Một}{chapter.1}{}}\n\\@writefile{toc}{\\contentsline {section}{\\numberline {1.1}Từ Chương\\nobreakspace  {}\\ref {ch:one} đến \\ref *{sec:new}}{1}{section.1.1}}\n",
        )
        .unwrap();
        let numbering = Numbering::load(&build, &RelPath::parse("main.tex").unwrap());
        let symbols = scan(&root, "main.tex", &numbering).unwrap();
        let headings: Vec<_> = symbols
            .outline
            .iter()
            .map(|h| (h.number.as_deref(), h.title.as_str()))
            .collect();
        assert_eq!(
            headings,
            [
                (None, "Tóm tắt"),
                (None, "Thêm"),
                (Some("1"), "Một"),
                (None, "Mới"),
                (Some("1.1"), "Từ Chương 1 đến sec:new"),
            ]
        );
    }

    #[test]
    fn titles_read_like_the_document() {
        for (latex, plain) in [
            ("\\centering\\Large{Lời cảm ơn}", "Lời cảm ơn"),
            (
                "Tiếng~Việt \\& \\textbf{mô hình}\\label{x}",
                "Tiếng Việt & mô hình",
            ),
            (
                "\\texorpdfstring{$F_1$}{F1} score\\footnote{Note {a}}",
                "F1 score",
            ),
            ("Độ đo $F_\\beta$ 100\\%", "Độ đo F_\\beta 100%"),
            ("Two\\\\lines % note\n here", "Two lines here"),
            ("\\LaTeX{} và \\emph{Harness}", "LaTeX và Harness"),
            ("Trailing \\", "Trailing"),
            ("", ""),
        ] {
            assert_eq!(plain_text(latex, &Numbering::default()), plain, "{latex}");
        }
    }

    #[test]
    fn headings_may_have_a_short_form_and_span_lines() {
        let source = scan_source(
            "\\section[Ngắn]{Tiêu đề dài}\n\\subsection\n  {Trên\n  hai dòng}\n\\section{}\n\\section\n\nText\n\\sectionmark{x}\n",
            &Numbering::default(),
        );
        let titles: Vec<_> = source
            .events
            .iter()
            .map(|event| match event {
                Event::Heading { title, line, .. } => (title.as_str(), *line),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(titles, [("Ngắn", 1), ("Trên hai dòng", 2), ("", 5)]);
    }

    #[test]
    fn labels_say_what_they_point_at() {
        let symbols = project(&[(
            "main.tex",
            "\\section{Method}\\label{sec:method}\n\\begin{figure}\n\\caption[Short]{Long}\n\\label{fig:a}\n\\end{figure}\n\\begin{equation}\\label{eq:b}\\end{equation}\n% \\label{gone}\n\\begin{verbatim}\n\\label{gone}\n\\end{verbatim}\n\\verb|\\label{gone}|\\label{eq:b}\n",
        )]);
        let labels: Vec<_> = symbols
            .labels
            .iter()
            .map(|l| (l.name.as_str(), l.context.as_str()))
            .collect();
        assert_eq!(
            labels,
            [
                ("sec:method", "Method"),
                ("fig:a", "Short"),
                ("eq:b", "Method")
            ]
        );
    }

    #[test]
    fn definitions_are_found_and_their_bodies_are_not_content() {
        let symbols = project(&[
            (
                "main.tex",
                "\\newcommand{\\chap}[2]{\\section{#1}\\label{sec:#2}}\n\\newcommand\\opt[2][x]{#1#2}\n\\def\\pair#1#2{\\label{no}}\n\\NewDocumentCommand{\\doc}{s o m m}{\\label{no}}\n\\DeclareMathOperator*{\\argmax}{arg\\,max}\n\\newtheorem{dinhly}{Định lý}\n\\newenvironment{box}[1]{\\section{no}}{\\label{no}}\n\\section{Yes}\n",
            ),
            (
                "thesis.cls",
                "\\def\\@internal{x}\\newcommand{\\stuname}[1]{#1}\\section{no}",
            ),
        ]);
        let macros: Vec<_> = symbols
            .macros
            .iter()
            .map(|m| (m.name.as_str(), m.arguments))
            .collect();
        assert_eq!(
            macros,
            [
                ("argmax", 0),
                ("chap", 2),
                ("doc", 2),
                ("opt", 1),
                ("pair", 2),
                ("stuname", 1),
            ]
        );
        assert_eq!(symbols.environments, ["box", "dinhly"]);
        assert_eq!(outline(&symbols), [(2, "Yes", "main.tex", 8)]);
        assert!(symbols.labels.is_empty());
    }

    #[test]
    fn citation_keys_come_from_bib_files_and_bibitems() {
        let symbols = project(&[
            (
                "refs.bib",
                "@comment{x, y}\n@article{le2026,\n  title = {{Tri thức} tiếng Việt},\n  author = {Lê, Kim Hùng and Smith, Jo and Doe, A},\n  year = 2026,\n}\n@Book(knuth, author = \"Donald Knuth\", booktitle={no}, date={1984-01-01}, title={The \\TeX book})\n@misc{broken, title = {no end\n@misc{last,}\n",
            ),
            (
                "main.tex",
                "\\begin{thebibliography}{9}\n\\bibitem{le2026} Again\n\\bibitem[A]{web} \\textit{Trang web}, 2025.\n\\end{thebibliography}\n",
            ),
        ]);
        let citations: Vec<_> = symbols
            .citations
            .iter()
            .map(|c| (c.key.as_str(), c.source.as_str(), c.title.as_str()))
            .collect();
        assert_eq!(
            citations,
            [
                ("le2026", "Lê et al., 2026", "Tri thức tiếng Việt"),
                ("knuth", "Knuth, 1984", "The TeXbook"),
                ("broken", "", "no end"),
                ("last", "", ""),
                ("web", "", "Trang web, 2025."),
            ]
        );
    }

    #[test]
    fn broken_source_is_read_as_far_as_possible() {
        for text in [
            "\\section{",
            "\\section{Mở\\",
            "\\",
            "%",
            "\\label",
            "\\verb",
            "\\verb|",
            "\\def",
            "\\begin{verbatim}",
            "$ệ",
            "\\newcommand{\\ệ",
            "\\section{a}}}\\'ế",
        ] {
            scan_source(text, &Numbering::default());
            plain_text(text, &Numbering::default());
            bib_entries(text);
        }
        bib_entries("@");
        bib_entries("@a{");
        bib_entries("@a{ệ, title=ệ");
        bib_entries("@a{ệ, title=\"ệ");
    }
}
