//! Text search over the files of a project, line by line.
//!
//! It finds what the editor's own find does in one file: upper and lower case are the same
//! unless asked otherwise, and so are the two ways Unicode writes an accented letter (`ế` as one
//! character, or as `e` followed by its marks, which is how text copied from a PDF often comes).

use std::borrow::Cow;
use std::ops::Range;
use std::path::Path;

use regex::{Regex, RegexBuilder};
use serde::Serialize;
use ts_rs::TS;
use unicode_normalization::char::canonical_combining_class;
use unicode_normalization::{IsNormalized, UnicodeNormalization, is_nfc_quick, is_nfkc_quick};

use crate::files::{self, EntryKind, FileError};
use crate::paths::{RelPath, resolve};

/// The search stops here; so many results only say that the search is too broad.
pub const MAX_MATCHES: usize = 1000;
/// Longest text to search for, in bytes.
const MAX_QUERY: usize = 2000;
/// Larger files are data that the editor would not open well either.
const MAX_SEARCHED_BYTES: u64 = 20 * 1024 * 1024;
/// Characters shown around a match. A paragraph is often a single line in LaTeX.
const CONTEXT_BEFORE: usize = 32;
const CONTEXT_AFTER: usize = 120;
const MAX_SHOWN_MATCH: usize = 200;

#[derive(Debug, thiserror::Error)]
pub enum SearchError {
    #[error("{0}")]
    Pattern(String),
    #[error(transparent)]
    File(#[from] FileError),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    /// The text is a regular expression, matched within each line.
    pub regexp: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchMatch {
    /// 1-based.
    pub line: u32,
    /// 1-based, in UTF-16 units like the editor's positions.
    pub column: u32,
    /// In UTF-16 units.
    pub length: u32,
    /// The text of the line around the match, shortened with `…`.
    pub before: String,
    pub text: String,
    pub after: String,
}

/// The matches of one file, in order; never empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileMatches {
    pub path: String,
    pub matches: Vec<SearchMatch>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchResults {
    pub files: Vec<FileMatches>,
    /// There are more matches than these.
    pub truncated: bool,
}

/// Searches the text files below `root`, in the order of their paths.
pub fn search(
    root: &Path,
    query: &str,
    options: SearchOptions,
) -> Result<SearchResults, SearchError> {
    let mut results = SearchResults::default();
    if query.is_empty() {
        return Ok(results);
    }
    let matcher = Matcher::new(query, options)?;
    let mut room = MAX_MATCHES;
    for entry in files::list_tree(root)? {
        if entry.kind != EntryKind::File || entry.size > MAX_SEARCHED_BYTES {
            continue;
        }
        let Ok(rel) = RelPath::parse(&entry.path) else {
            continue;
        };
        if !files::is_text_path(&rel) {
            continue;
        }
        // The file may be deleted or replaced while the project is searched.
        let Some(bytes) = resolve(root, &rel)
            .ok()
            .and_then(|path| std::fs::read(path).ok())
        else {
            continue;
        };
        // One more than there is room for tells whether the results are complete.
        let mut matches = matcher.matches(&String::from_utf8_lossy(&bytes), room + 1);
        results.truncated = matches.len() > room;
        matches.truncate(room);
        room -= matches.len();
        if !matches.is_empty() {
            results.files.push(FileMatches {
                path: entry.path,
                matches,
            });
        }
        if results.truncated {
            break;
        }
    }
    Ok(results)
}

struct Matcher {
    pattern: Regex,
    options: SearchOptions,
}

impl Matcher {
    fn new(query: &str, options: SearchOptions) -> Result<Self, SearchError> {
        if query.len() > MAX_QUERY {
            return Err(SearchError::Pattern("the search text is too long".into()));
        }
        let source = if options.regexp {
            query.nfc().collect()
        } else {
            regex::escape(&query.nfkc().collect::<String>())
        };
        // The regex crate takes time linear in the text, so no pattern can hang the search.
        let pattern = RegexBuilder::new(&source)
            .case_insensitive(!options.case_sensitive)
            .build()
            .map_err(|err| SearchError::Pattern(explain(&err)))?;
        Ok(Self { pattern, options })
    }

    /// At most `limit` matches in `text`.
    fn matches(&self, text: &str, limit: usize) -> Vec<SearchMatch> {
        let mut out = Vec::new();
        // The browser drops a byte order mark too.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        for (index, line) in lines(text).enumerate() {
            let normalized = Normalized::new(line, self.options.regexp);
            // UTF-16 length of the line up to the byte `counted`.
            let (mut counted, mut column) = (0, 0);
            for found in self.pattern.find_iter(&normalized.text) {
                if found.is_empty()
                    || (self.options.whole_word && !is_whole_word(&normalized.text, &found.range()))
                {
                    continue;
                }
                if out.len() == limit {
                    return out;
                }
                let range = normalized.original(found.range());
                column += utf16_len(&line[counted..range.start]);
                counted = range.start;
                out.push(SearchMatch {
                    line: index as u32 + 1,
                    column: column as u32 + 1,
                    length: utf16_len(&line[range.clone()]) as u32,
                    before: context_before(&line[..range.start]),
                    text: shorten(&line[range.clone()], MAX_SHOWN_MATCH),
                    after: shorten(line[range.end..].trim_end(), CONTEXT_AFTER),
                });
            }
        }
        out
    }
}

/// The reason alone; the full message also draws the pattern over several lines.
fn explain(err: &regex::Error) -> String {
    match err {
        regex::Error::CompiledTooBig(_) => "the pattern is too large".into(),
        other => {
            let message = other.to_string();
            let reason = message.lines().last().unwrap_or_default();
            reason.strip_prefix("error: ").unwrap_or(reason).to_owned()
        }
    }
}

/// Lines as the editor counts them: ended by `\n`, `\r\n` or a lone `\r`.
fn lines(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = Some(text);
    std::iter::from_fn(move || {
        let text = rest?;
        let Some(end) = text.find(['\n', '\r']) else {
            rest = None;
            return Some(text);
        };
        let ending = if text[end..].starts_with("\r\n") {
            2
        } else {
            1
        };
        rest = Some(&text[end + ending..]);
        Some(&text[..end])
    })
}

/// A line in normal form, and where its parts came from.
struct Normalized<'a> {
    text: Cow<'a, str>,
    /// Start of each letter with its marks, here and in the line, then both ends. Empty when the
    /// line already was in normal form.
    offsets: Vec<(usize, usize)>,
}

impl<'a> Normalized<'a> {
    /// Plain text also matches compatible characters, such as a non-breaking space for a space.
    /// A regular expression may be looking for exactly those.
    fn new(line: &'a str, canonical_only: bool) -> Self {
        let unchanged = line.is_ascii()
            || IsNormalized::Yes
                == if canonical_only {
                    is_nfc_quick(line.chars())
                } else {
                    is_nfkc_quick(line.chars())
                };
        if unchanged {
            return Self {
                text: Cow::Borrowed(line),
                offsets: Vec::new(),
            };
        }
        let mut text = String::with_capacity(line.len());
        let mut offsets = Vec::new();
        let mut start = 0;
        let ends = line
            .char_indices()
            .skip(1)
            .filter(|(_, c)| canonical_combining_class(*c) == 0)
            .map(|(at, _)| at)
            .chain([line.len()]);
        for end in ends {
            offsets.push((text.len(), start));
            if canonical_only {
                text.extend(line[start..end].nfc());
            } else {
                text.extend(line[start..end].nfkc());
            }
            start = end;
        }
        offsets.push((text.len(), line.len()));
        Self {
            text: Cow::Owned(text),
            offsets,
        }
    }

    /// The part of the line that `range` of the normal form came from.
    fn original(&self, range: Range<usize>) -> Range<usize> {
        if self.offsets.is_empty() {
            return range;
        }
        let first = self.offsets.partition_point(|(at, _)| *at <= range.start) - 1;
        let last = self.offsets.partition_point(|(at, _)| *at < range.end);
        self.offsets[first].1..self.offsets[last].1
    }
}

/// Neither end of `range` is inside a word.
fn is_whole_word(text: &str, range: &Range<usize>) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    [range.start, range.end]
        .into_iter()
        .all(|at| !(word(text[..at].chars().next_back()) && word(text[at..].chars().next())))
}

fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

fn shorten(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

/// The end of `text`, from the start of a word.
fn context_before(text: &str) -> String {
    let text = text.trim_start();
    let Some((start, _)) = text.char_indices().rev().nth(CONTEXT_BEFORE) else {
        return text.to_owned();
    };
    let tail = &text[start..];
    let word = tail
        .find(char::is_whitespace)
        .map(|at| tail[at..].trim_start())
        .filter(|rest| !rest.is_empty());
    format!("…{}", word.unwrap_or(tail))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: SearchOptions = SearchOptions {
        case_sensitive: false,
        whole_word: false,
        regexp: false,
    };
    const CASE: SearchOptions = SearchOptions {
        case_sensitive: true,
        ..PLAIN
    };
    const WORD: SearchOptions = SearchOptions {
        whole_word: true,
        ..PLAIN
    };
    const REGEXP: SearchOptions = SearchOptions {
        regexp: true,
        ..PLAIN
    };

    fn project(files: &[(&str, &[u8])]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, content) in files {
            let path = dir.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        dir
    }

    /// Line, column and length of each match.
    fn places(text: &str, query: &str, options: SearchOptions) -> Vec<(u32, u32, u32)> {
        Matcher::new(query, options)
            .unwrap()
            .matches(text, MAX_MATCHES)
            .into_iter()
            .map(|m| (m.line, m.column, m.length))
            .collect()
    }

    #[test]
    fn every_text_file_is_searched_and_others_are_not() {
        let dir = project(&[
            ("main.tex", b"Alpha\n\nan alpha and an ALPHA\n"),
            ("chapters/one.tex", b"nothing\nalpha"),
            ("refs.bib", b"@book{alpha}"),
            ("figure.png", b"alpha"),
            ("paper.pdf", b"alpha"),
        ]);
        let results = search(dir.path(), "alpha", PLAIN).unwrap();
        let found: Vec<_> = results
            .files
            .iter()
            .map(|f| (f.path.as_str(), f.matches.len()))
            .collect();
        assert_eq!(
            found,
            [("chapters/one.tex", 1), ("main.tex", 3), ("refs.bib", 1)]
        );
        assert!(!results.truncated);
        assert_eq!(
            search(dir.path(), "", PLAIN).unwrap(),
            SearchResults::default()
        );
    }

    #[test]
    fn options_narrow_the_search() {
        let text = "Model, model and models; \\model{x} my_model";
        assert_eq!(places(text, "model", PLAIN).len(), 5);
        assert_eq!(places(text, "Model", CASE), [(1, 1, 5)]);
        assert_eq!(
            places(text, "model", WORD),
            [(1, 1, 5), (1, 8, 5), (1, 27, 5)]
        );
        assert_eq!(places(text, r"models?\b[;{]", REGEXP).len(), 2);
        assert_eq!(places("a\nb", "x*", REGEXP), []);
    }

    #[test]
    fn latex_is_searched_as_written() {
        let text = "See \\textbf{a.b} and \\ref{x}, 100\\% (new)";
        assert_eq!(places(text, "\\textbf{", PLAIN), [(1, 5, 8)]);
        assert_eq!(places(text, "\\ref", WORD), [(1, 22, 4)]);
        assert_eq!(places(text, "a.b", PLAIN).len(), 1);
        assert_eq!(places(text, "a?b", PLAIN).len(), 0);
        assert_eq!(places(text, "(", PLAIN).len(), 1);
    }

    #[test]
    fn vietnamese_matches_in_either_unicode_form() {
        let composed = "Đánh giá tiếng Việt";
        let decomposed: String = composed.nfd().collect();
        assert_ne!(composed, decomposed);
        for query in ["TIẾNG việt", &"TIẾNG việt".nfd().collect::<String>()] {
            assert_eq!(places(composed, query, PLAIN), [(1, 10, 10)]);
            // Each mark is a character of its own in this line.
            let [(line, column, length)] = places(&decomposed, query, PLAIN)[..] else {
                panic!("one match");
            };
            let units: Vec<u16> = decomposed.encode_utf16().collect();
            let start = column as usize - 1;
            let text = String::from_utf16(&units[start..start + length as usize]).unwrap();
            assert_eq!(
                (line, text.nfc().collect::<String>()),
                (1, "tiếng Việt".into())
            );
        }
        // A letter without its marks is another letter.
        assert_eq!(places(&decomposed, "tieng", PLAIN), []);
        assert_eq!(places(&decomposed, r"ti\wng", REGEXP).len(), 1);
    }

    #[test]
    fn compatible_characters_match_in_plain_text() {
        assert_eq!(places("Bảng\u{a0}1: ﬁle", "bảng 1", PLAIN), [(1, 1, 6)]);
        assert_eq!(places("Bảng\u{a0}1: ﬁle", "file", PLAIN), [(1, 9, 3)]);
        assert_eq!(places("Bảng\u{a0}1", r"\u{a0}", REGEXP), [(1, 5, 1)]);
    }

    #[test]
    fn positions_are_those_of_the_editor() {
        // An emoji is two UTF-16 units; every kind of line ending counts once.
        let text = "\u{feff}😀 x\r\ny x\rx x\n\nx";
        assert_eq!(
            places(text, "x", PLAIN),
            [(1, 4, 1), (2, 3, 1), (3, 1, 1), (3, 3, 1), (5, 1, 1)]
        );
    }

    #[test]
    fn long_lines_are_shortened_around_the_match() {
        let line = format!("  {}needle{}", "từ ".repeat(50), " sau".repeat(100));
        let found = &Matcher::new("needle", PLAIN).unwrap().matches(&line, 1)[0];
        assert!(found.before.starts_with("…từ "), "{}", found.before);
        assert!(found.before.chars().count() <= CONTEXT_BEFORE + 1);
        assert_eq!(found.text, "needle");
        assert_eq!(found.after.chars().count(), CONTEXT_AFTER + 1);
        assert!(found.after.ends_with('…'));

        let short = &Matcher::new("b", PLAIN).unwrap().matches("\t a b c ", 1)[0];
        assert_eq!((&*short.before, &*short.after), ("a ", " c"));
    }

    #[test]
    fn too_many_matches_are_cut_and_reported() {
        let many = "x\n".repeat(MAX_MATCHES);
        let dir = project(&[("a.tex", many.as_bytes())]);
        assert!(!search(dir.path(), "x", PLAIN).unwrap().truncated);

        std::fs::write(dir.path().join("b.tex"), "x").unwrap();
        let results = search(dir.path(), "x", PLAIN).unwrap();
        assert!(results.truncated);
        assert_eq!(results.files.len(), 1);
        assert_eq!(results.files[0].matches.len(), MAX_MATCHES);
    }

    #[test]
    fn broken_patterns_are_explained_in_one_line() {
        let explain = |query: &str| match Matcher::new(query, REGEXP) {
            Err(SearchError::Pattern(reason)) => reason,
            _ => panic!("{query} should not compile"),
        };
        assert_eq!(explain("(a"), "unclosed group");
        assert_eq!(explain(r"\w{1000}{1000}"), "the pattern is too large");
        assert_eq!(explain(&"a".repeat(3000)), "the search text is too long");
    }
}
