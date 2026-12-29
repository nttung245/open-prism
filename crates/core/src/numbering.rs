//! The chapter and section numbers of the last PDF, for the outline.
//!
//! They are read from the `.aux` files TeX wrote for it, not counted in the source: a class may
//! number in its own way, start again in an appendix or leave the front matter out. A heading
//! written since then has no number until the next compilation.

use std::collections::{BTreeMap, HashSet};
use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::paths::RelPath;
use crate::symbols::{Cursor, Heading, heading_level, plain_text};

/// All `.aux` files of one document together; a larger set is not a document's.
const MAX_AUX_BYTES: u64 = 16 * 1024 * 1024;
/// Longest list pair compared title by title. Beyond it only the equal ends get their numbers.
const MAX_COMPARED: usize = 4_000_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Numbering {
    /// The table of contents, in document order.
    entries: Vec<Entry>,
    /// What `\ref` prints, by label.
    labels: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    level: u8,
    title: String,
    /// `None` for a heading the document does not number.
    number: Option<String>,
}

impl Numbering {
    /// The numbers of the last PDF made from `main_file`; empty when there are none.
    pub fn load(build_dir: &Path, main_file: &RelPath) -> Self {
        let saved = std::fs::read(build_dir.join(saved_name(main_file)))
            .ok()
            .and_then(|json| serde_json::from_slice(&json).ok());
        // A project compiled by an older version has the files of TeX only.
        saved.unwrap_or_else(|| Self::read(build_dir, main_file))
    }

    /// Keeps the numbers of the PDF just made: TeX rewrites its own files during a run, so
    /// they cannot be read at any time. Does nothing when TeX left no `.aux` file.
    pub(crate) fn save(build_dir: &Path, main_file: &RelPath) -> std::io::Result<()> {
        if !build_dir.join(aux_name(main_file)).is_file() {
            return Ok(());
        }
        let json = serde_json::to_vec(&Self::read(build_dir, main_file))?;
        let mut temp = tempfile::NamedTempFile::new_in(build_dir)?;
        temp.write_all(&json)?;
        temp.persist(build_dir.join(saved_name(main_file)))?;
        Ok(())
    }

    /// What `\ref{label}` prints.
    pub(crate) fn label(&self, label: &str) -> Option<&str> {
        self.labels.get(label.trim()).map(String::as_str)
    }

    fn read(build_dir: &Path, main_file: &RelPath) -> Self {
        let mut aux = Aux::default();
        aux.read(build_dir, &aux_name(main_file));
        let mut numbering = Self {
            entries: Vec::new(),
            labels: aux.labels,
        };
        numbering.entries = aux
            .contents
            .iter()
            .map(|(level, line)| {
                let (number, title) = split_number(*level, line);
                Entry {
                    level: *level,
                    title: plain_text(title, &numbering),
                    number: number
                        .map(|number| plain_text(number, &numbering))
                        .filter(|number| !number.is_empty()),
                }
            })
            .collect();
        numbering
    }

    /// Gives the headings of the source their numbers. Edits since the PDF are allowed for: a
    /// heading is found by its title, or by its place between two others that are.
    pub(crate) fn assign(&self, outline: &mut [Heading]) {
        let mut headings: Vec<&mut Heading> = outline.iter_mut().filter(|h| !h.starred).collect();
        let keys: Vec<_> = headings.iter().map(|h| (h.level, fold(&h.title))).collect();
        let entries: Vec<_> = self
            .entries
            .iter()
            .map(|e| (e.level, fold(&e.title)))
            .collect();
        let mut number = |heading: usize, entry: &Entry| {
            headings[heading].number.clone_from(&entry.number);
        };

        let (mut heading_start, mut entry_start) = (0, 0);
        let matches = common(&keys, &entries);
        for (heading, entry) in matches.into_iter().chain([(keys.len(), entries.len())]) {
            // Renamed headings: as many, at the same levels, between two that are unchanged.
            let between = &self.entries[entry_start..entry];
            let levels = |entries: &[&Entry]| {
                entries
                    .iter()
                    .map(|e| e.level)
                    .eq(keys[heading_start..heading].iter().map(|(level, _)| *level))
            };
            let all: Vec<&Entry> = between.iter().collect();
            // `\addcontentsline` adds entries without a heading of their own.
            let numbered: Vec<&Entry> = between.iter().filter(|e| e.number.is_some()).collect();
            if let Some(entries) = [all, numbered].into_iter().find(|e| levels(e)) {
                for (offset, entry) in entries.into_iter().enumerate() {
                    number(heading_start + offset, entry);
                }
            }
            if let Some(entry) = self.entries.get(entry).filter(|_| heading < keys.len()) {
                number(heading, entry);
            }
            (heading_start, entry_start) = (heading + 1, entry + 1);
        }
    }
}

fn aux_name(main_file: &RelPath) -> String {
    format!("{}.aux", main_file.file_stem())
}

fn saved_name(main_file: &RelPath) -> String {
    format!("{}.numbers.json", main_file.file_stem())
}

/// The letters and digits of a title, which survive the way TeX rewrites it.
fn fold(title: &str) -> String {
    title
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// `\numberline {4.3}Title` → `4.3` and `Title`.
fn split_number(level: u8, line: &str) -> (Option<&str>, &str) {
    let mut cursor = Cursor::new(line);
    loop {
        let mut ahead = cursor.clone();
        ahead.skip_space();
        if ahead.peek() != Some(b'\\') {
            break;
        }
        match ahead.next_command() {
            Some("protect") => cursor = ahead,
            // memoir: `\chapternumberline`, `\partnumberline`. KOMA-Script: `\nonumberline`.
            Some(name) if name.ends_with("numberline") && name != "nonumberline" => {
                let number = ahead.group();
                return (number, ahead.rest());
            }
            _ => break,
        }
    }
    // The standard classes write `\part` as `I\hspace {1em}Title`.
    if level == 0
        && let Some((number, title)) = line.split_once("\\hspace")
    {
        return (Some(number), title.split_once('}').map_or(title, |t| t.1));
    }
    (None, line)
}

#[derive(Default)]
struct Aux {
    contents: Vec<(u8, String)>,
    labels: BTreeMap<String, String>,
    read: HashSet<String>,
    bytes: u64,
}

impl Aux {
    /// Adds a file and those it reads with `\@input`, one for each `\include`.
    fn read(&mut self, build_dir: &Path, path: &str) {
        let Ok(rel) = RelPath::parse(path) else {
            return;
        };
        if !self.read.insert(rel.to_string()) {
            return;
        }
        let file = rel.to_path(build_dir);
        let Ok(meta) = std::fs::metadata(&file) else {
            return;
        };
        self.bytes = self.bytes.saturating_add(meta.len());
        if !meta.is_file() || self.bytes > MAX_AUX_BYTES {
            return;
        }
        let Ok(bytes) = std::fs::read(&file) else {
            return;
        };
        self.scan(build_dir, &String::from_utf8_lossy(&bytes));
    }

    fn scan(&mut self, build_dir: &Path, text: &str) {
        let mut cursor = Cursor::new(text);
        while let Some(name) = cursor.next_command() {
            match name {
                "@input" => {
                    if let Some(path) = cursor.group() {
                        self.read(build_dir, path);
                    }
                }
                "@writefile" => {
                    if let (Some("toc"), Some(line)) = (cursor.group(), cursor.group()) {
                        self.contents.extend(contents_line(line));
                    }
                }
                "newlabel" => {
                    if let (Some(label), Some(value)) = (cursor.group(), cursor.group())
                        && let Some(number) = Cursor::new(value).group()
                    {
                        let number = plain_text(number, &Numbering::default());
                        if !number.is_empty() {
                            self.labels.insert(label.to_owned(), number);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// `\contentsline {section}{\numberline {4.3}Title}{37}{section.4.3}` → its level and
/// `\numberline {4.3}Title`.
fn contents_line(line: &str) -> Option<(u8, String)> {
    let mut cursor = Cursor::new(line);
    while let Some(name) = cursor.next_command() {
        if name != "contentsline" {
            continue;
        }
        let level = match cursor.group()? {
            // memoir's name for a chapter after `\appendix`.
            "appendix" => 1,
            kind => heading_level(kind)?,
        };
        return Some((level, cursor.group()?.to_owned()));
    }
    None
}

/// Positions of a longest common subsequence of two lists.
fn common<T: PartialEq>(a: &[T], b: &[T]) -> Vec<(usize, usize)> {
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (rest_a, rest_b) = (&a[start..], &b[start..]);
    let end = rest_a
        .iter()
        .rev()
        .zip(rest_b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (rows, columns) = (rest_a.len() - end, rest_b.len() - end);

    let mut pairs: Vec<_> = (0..start).map(|i| (i, i)).collect();
    if rows.saturating_mul(columns) <= MAX_COMPARED {
        // `lengths[i][j]`: the longest for what follows position i of `a` and j of `b`.
        let width = columns + 1;
        let mut lengths = vec![0_u32; (rows + 1) * width];
        for i in (0..rows).rev() {
            for j in (0..columns).rev() {
                lengths[i * width + j] = if rest_a[i] == rest_b[j] {
                    lengths[(i + 1) * width + j + 1] + 1
                } else {
                    lengths[(i + 1) * width + j].max(lengths[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < rows && j < columns {
            if rest_a[i] == rest_b[j] {
                pairs.push((start + i, start + j));
                (i, j) = (i + 1, j + 1);
            } else if lengths[(i + 1) * width + j] >= lengths[i * width + j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.extend((0..end).map(|i| (a.len() - end + i, b.len() - end + i)));
    pairs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn main_file() -> RelPath {
        RelPath::parse("main.tex").unwrap()
    }

    fn build(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = dir.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    fn numbering(aux: &str) -> Numbering {
        Numbering::read(build(&[("main.aux", aux)]).path(), &main_file())
    }

    fn entries(numbering: &Numbering) -> Vec<(u8, Option<&str>, &str)> {
        numbering
            .entries
            .iter()
            .map(|e| (e.level, e.number.as_deref(), e.title.as_str()))
            .collect()
    }

    fn toc(kind: &str, title: &str) -> String {
        format!(
            "\\@writefile{{toc}}{{\\contentsline {{{kind}}}{{{title}}}{{1}}{{x.1}}\\protected@file@percent }}\n"
        )
    }

    /// The numbers `aux` gives to headings written as (level, title).
    fn assigned(aux: &str, headings: &[(u8, &str)]) -> Vec<Option<String>> {
        let mut outline: Vec<Heading> = headings
            .iter()
            .map(|(level, title)| Heading {
                title: (*title).to_owned(),
                level: *level,
                ..Heading::default()
            })
            .collect();
        numbering(aux).assign(&mut outline);
        outline.into_iter().map(|h| h.number).collect()
    }

    fn sections(titles: &[&str]) -> String {
        titles
            .iter()
            .enumerate()
            .map(|(i, title)| toc("section", &format!("\\numberline {{{}}}{title}", i + 1)))
            .collect()
    }

    #[test]
    fn included_files_come_in_the_order_of_the_document() {
        let dir = build(&[
            (
                "main.aux",
                "\\relax \n\\@input{chapters/one.aux}\n\\@writefile{toc}{\\contentsline {appendix}{\\chapternumberline {A}Phụ lục}{9}{appendix.A}\\protected@file@percent }\n\\@input{main.aux}\\@input{../../etc/passwd}\\@input{gone.aux}\n\\gdef \\@abspage@last{9}\n",
            ),
            (
                "chapters/one.aux",
                "\\@writefile{toc}{\\contentsline {chapter}{\\chapternumberline {1}Tổng quan}{3}{chapter.1}\\protected@file@percent }\n\\@writefile{lof}{\\addvspace {10pt}}\n\\newlabel{ch:one}{{1}{3}{Tổng quan}{chapter.1}{}}\n\\@writefile{toc}{\\contentsline {section}{\\numberline {1.1}Sau Chương \\ref {ch:one}}{3}{section.1.1}\\protected@file@percent }\n\\@writefile{lof}{\\contentsline {figure}{\\numberline {1.1}{\\ignorespaces Hình}}{4}{figure.1.1}}\n",
            ),
        ]);
        let numbering = Numbering::read(dir.path(), &main_file());
        assert_eq!(
            entries(&numbering),
            [
                (1, Some("1"), "Tổng quan"),
                (2, Some("1.1"), "Sau Chương 1"),
                (1, Some("A"), "Phụ lục"),
            ]
        );
        assert_eq!(numbering.label("ch:one"), Some("1"));
        assert_eq!(numbering.label("no"), None);
    }

    #[test]
    fn classes_write_numbers_in_their_own_ways() {
        for (kind, line, number, title) in [
            ("part", "I\\hspace  {1em}Mở đầu", Some("I"), "Mở đầu"),
            ("part", "\\partnumberline {II}Hai", Some("II"), "Hai"),
            ("part", "Không số", None, "Không số"),
            (
                "section",
                "\\protect \\numberline {IV}Kết quả",
                Some("IV"),
                "Kết quả",
            ),
            (
                "subsection",
                "\\numberline {\\mbox {IV-A}}Bảng",
                Some("IV-A"),
                "Bảng",
            ),
            ("section", "\\nonumberline Lời cảm ơn", None, "Lời cảm ơn"),
            ("section", "\\numberline {}Trống", None, "Trống"),
            ("chapter", "Tóm tắt", None, "Tóm tắt"),
            ("section", "\\emph {Nghiêng}", None, "Nghiêng"),
        ] {
            let numbering = numbering(&toc(kind, line));
            let level = heading_level(kind).unwrap();
            assert_eq!(entries(&numbering), [(level, number, title)], "{line}");
        }
        // Not headings.
        assert_eq!(numbering(&toc("figure", "\\numberline {1}x")).entries, []);
        assert_eq!(
            numbering("\\@writefile{toc}{\\defcounter {refsection}{0}\\relax }").entries,
            []
        );
    }

    #[test]
    fn edits_since_the_pdf_leave_the_other_numbers_in_place() {
        let aux = sections(&["One", "Two", "Kết quả", "Four"]);
        let numbers = |titles: &[&str]| {
            let headings: Vec<_> = titles.iter().map(|title| (2, *title)).collect();
            assigned(&aux, &headings)
                .into_iter()
                .map(|n| n.unwrap_or_else(|| "-".to_owned()))
                .collect::<Vec<_>>()
                .join(" ")
        };
        assert_eq!(numbers(&["One", "Two", "Kết quả", "Four"]), "1 2 3 4");
        assert_eq!(
            numbers(&["One", "New", "Two", "Kết quả", "Four"]),
            "1 - 2 3 4"
        );
        // The new heading has the title of a later one.
        assert_eq!(numbers(&["One", "Kết quả", "Two", "Four"]), "1 - 2 4");
        assert_eq!(numbers(&["One", "Kết quả", "Four"]), "1 3 4");
        assert_eq!(numbers(&["One", "Second", "Third", "Four"]), "1 2 3 4");
        assert_eq!(numbers(&["One", "Second", "Four"]), "1 - 4");
        assert_eq!(numbers(&["ONE", "Two.", "Kết  quả", "\"Four\""]), "1 2 3 4");
        assert_eq!(numbers(&[]), "");
    }

    #[test]
    fn a_renamed_heading_keeps_its_number_only_at_its_level() {
        let aux = [
            toc("chapter", "Tóm tắt"),
            toc("chapter", "\\numberline {1}One"),
            toc("section", "\\numberline {1.1}Part"),
            toc("chapter", "\\numberline {2}Two"),
        ]
        .concat();
        let number = |headings: &[(u8, &str)]| {
            assigned(&aux, headings)
                .into_iter()
                .map(Option::unwrap_or_default)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            number(&[(1, "One"), (2, "New"), (1, "Two")]),
            ["1", "1.1", "2"]
        );
        assert_eq!(
            number(&[(1, "One"), (3, "Part"), (1, "Two")]),
            ["1", "", "2"]
        );
        // The entry without a number has no heading in the source.
        assert_eq!(
            number(&[(1, "First"), (2, "Part"), (1, "Two")]),
            ["1", "1.1", "2"]
        );
    }

    #[test]
    fn starred_headings_have_no_number() {
        let mut outline = [true, false].map(|starred| Heading {
            title: "Same".to_owned(),
            level: 2,
            starred,
            ..Heading::default()
        });
        numbering(&sections(&["Same"])).assign(&mut outline);
        assert_eq!(outline[0].number, None);
        assert_eq!(outline[1].number.as_deref(), Some("1"));
    }

    #[test]
    fn saved_numbers_stay_while_tex_rewrites_its_files() {
        let dir = build(&[("main.aux", &sections(&["One", "Two"]))]);
        let load = || Numbering::load(dir.path(), &main_file());
        let numbers = load();
        assert_eq!(numbers.entries.len(), 2);
        Numbering::save(dir.path(), &main_file()).unwrap();

        std::fs::write(dir.path().join("main.aux"), "\\relax \n").unwrap();
        assert_eq!(load(), numbers);
        Numbering::save(dir.path(), &main_file()).unwrap();
        assert_eq!(load(), Numbering::default());

        // Another main file, and a build folder that does not exist.
        let other = RelPath::parse("slides/talk.tex").unwrap();
        Numbering::save(dir.path(), &other).unwrap();
        assert_eq!(Numbering::load(dir.path(), &other), Numbering::default());
        assert!(!dir.path().join("talk.numbers.json").exists());
        assert_eq!(
            Numbering::load(&dir.path().join("gone"), &main_file()),
            Numbering::default()
        );
    }

    #[test]
    fn long_lists_and_broken_files_are_read_as_far_as_possible() {
        let titles: Vec<String> = (0..3000).map(|i| format!("Section {i}")).collect();
        let a: Vec<&str> = titles.iter().map(String::as_str).collect();
        let mut b = a.clone();
        b.reverse();
        // Too long to compare, and without equal ends.
        assert_eq!(common(&a, &b), []);
        assert_eq!(common(&a, &a).len(), 3000);
        for aux in [
            "\\@writefile{toc}{\\contentsline {section}{",
            "\\@writefile{toc}",
            "\\newlabel{a}",
            "\\newlabel{a}{}",
            "\\@input",
            "\\contentsline",
            "\\@writefile{toc}{\\contentsline {section}}",
        ] {
            assert_eq!(numbering(aux), Numbering::default(), "{aux}");
        }
    }
}
