//! Markdown to `doc.json`, for hosts that write notes without the editor.
//!
//! It gives the same blocks as `parseMarkdownToBlocks` of `packages/editor`; both are checked
//! against `tests/fixtures/markdown.json`, so a change here goes there too.

use crate::archive::{extension, limits, AUDIO_EXTS, VIDEO_EXTS};
use serde_json::{json, Map, Value};

const CHIP_CHAR: char = '\u{FFFC}';
/// A note with video or audio is stamped as v4, like the editor does.
const MEDIA_DOC_VERSION: u64 = 4;
const MAX_INDENT: usize = 4;

/// `doc.json` of `markdown`. `chips` are the attachments it may name, as they are in a `doc.json`:
/// each needs `archivePath`, and what this version does not know is kept. A reference to something
/// else is left out, as in the editor. The ids come from `seed`: the core has no clock.
pub fn doc_json_from_markdown(
    title: &str,
    markdown: &str,
    chips: &[Map<String, Value>],
    seed: &str,
) -> String {
    let mut parser = Parser {
        chips,
        seed,
        next_id: 0,
        has_media: false,
    };
    let blocks = parser.blocks(markdown);
    let version = if parser.has_media {
        MEDIA_DOC_VERSION
    } else {
        limits().format_version
    };
    let title = match trim(title) {
        "" => "Untitled Note",
        title => title,
    };
    let doc = json!({ "version": version, "title": title, "blocks": blocks });
    format!("{doc:#}")
}

#[derive(Clone, Default, PartialEq)]
struct Marks {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    code: bool,
    link: Option<String>,
}

enum Run {
    Text(String, Marks),
    Chip(Value),
}

struct Parser<'a> {
    chips: &'a [Map<String, Value>],
    seed: &'a str,
    next_id: u64,
    has_media: bool,
}

impl Parser<'_> {
    fn id(&mut self, kind: char) -> String {
        self.next_id += 1;
        format!("{kind}-{}-{}", self.seed, self.next_id)
    }

    fn blocks(&mut self, markdown: &str) -> Vec<Value> {
        let source = markdown.replace("\r\n", "\n");
        let lines: Vec<&str> = source.split('\n').collect();
        let mut blocks = Vec::new();
        // Code of the diagrams in the last block: `note.md` repeats it after the image.
        let mut diagrams: Vec<String> = Vec::new();
        let mut i = 0;
        while i < lines.len() {
            let line = lines[i];
            let trimmed = trim(line);
            if trimmed.is_empty() {
                i += 1;
                continue;
            }
            if trimmed.starts_with("```") {
                if let Some((known, length)) = repeated_diagram(&diagrams, &lines[i..]) {
                    diagrams.remove(known);
                    i += length;
                    continue;
                }
                let end = (i + 1..lines.len())
                    .find(|&n| trim(lines[n]).starts_with("```"))
                    .unwrap_or(lines.len());
                let code = lines[i + 1..end].join("\n");
                i = end + 1;
                let children = normalize(vec![Run::Text(code, Marks::default())]);
                blocks.push(self.block("codeblock", Value::Array(children)));
                diagrams.clear();
                continue;
            }
            let block = if is_divider(trimmed) {
                i += 1;
                json!({ "id": self.id('b'), "type": "divider" })
            } else if trimmed.starts_with('|')
                && lines
                    .get(i + 1)
                    .is_some_and(|next| is_table_rule(trim(next)))
            {
                let mut rows = vec![self.row(line)];
                i += 2;
                while i < lines.len() && trim(lines[i]).starts_with('|') {
                    rows.push(self.row(lines[i]));
                    i += 1;
                }
                json!({ "id": self.id('b'), "type": "table", "rows": rows })
            } else if let Some((level, text)) = heading(trimmed) {
                i += 1;
                let mut block = self.text_block("heading", text);
                block["level"] = json!(level);
                block
            } else if let Some(item) = list_item(line) {
                i += 1;
                let mut block = self.text_block(item.kind, item.text);
                if item.indent > 0 {
                    block["indent"] = json!(item.indent);
                }
                if let Some(checked) = item.checked {
                    block["checked"] = json!(checked);
                }
                block
            } else if let Some(text) = quote(trimmed) {
                i += 1;
                self.text_block("quote", text)
            } else {
                let start = i;
                i += 1;
                while i < lines.len() && continues_paragraph(trim(lines[i])) {
                    i += 1;
                }
                self.text_block("paragraph", &lines[start..i].join(" "))
            };
            diagrams = diagram_codes(&block);
            blocks.push(block);
        }
        if blocks.is_empty() {
            blocks.push(self.block("paragraph", json!([])));
        }
        blocks
    }

    fn block(&mut self, kind: &str, children: Value) -> Value {
        json!({ "id": self.id('b'), "type": kind, "children": children })
    }

    fn text_block(&mut self, kind: &str, text: &str) -> Value {
        let children = self.inline(text);
        self.block(kind, children)
    }

    fn inline(&mut self, text: &str) -> Value {
        let runs = self.runs(text);
        Value::Array(normalize(runs))
    }

    fn row(&mut self, line: &str) -> Value {
        table_cells(line)
            .iter()
            .map(|cell| self.inline(trim(cell)))
            .collect()
    }

    /// Each nested call is for a text without the mark that held it, so the depth has a limit.
    fn runs(&mut self, src: &str) -> Vec<Run> {
        // Where each mark closes for the last time: without it, a text full of marks that never
        // close would be read to the end once for each.
        let last_close = MARKS.map(|(_, close, _)| src.rfind(close));
        let last_link = src.rfind(')').unwrap_or(0);
        // Every bracket before this one would fail for the same reason as the last that failed.
        let mut no_link_until = 0;
        let mut runs = Vec::new();
        let mut i = 0;
        while i < src.len() {
            let rest = &src[i..];
            let mut link_at = |at: usize, rules: Label| {
                let text = &src[at..];
                if at < no_link_until || at > last_link || !text.starts_with('[') {
                    return None;
                }
                bracketed(text, rules)
                    .map_err(|read| no_link_until = at + read)
                    .ok()
            };
            if rest.starts_with("![") {
                if let Some((alt, target, length)) = link_at(i + 1, Label::Image) {
                    runs.extend(self.chip(target, &unescape_brackets(alt), false));
                    i += 1 + length;
                    continue;
                }
            }
            let pair = MARKS
                .iter()
                .zip(last_close)
                .find_map(|(&(open, close, mark), last)| {
                    if last.is_none_or(|last| last < i + open.len())
                        || (mark == Mark::Italic && rest.starts_with("**"))
                    {
                        return None;
                    }
                    let inner = rest.strip_prefix(open)?;
                    let end = inner.find(close).filter(|&end| end > 0)?;
                    Some((&inner[..end], open.len() + end + close.len(), mark))
                });
            if let Some((inner, length, mark)) = pair {
                if mark == Mark::Code {
                    runs.push(Run::Text(inner.into(), mark.on(Marks::default())));
                } else {
                    runs.extend(self.runs(inner).into_iter().map(|run| match run {
                        Run::Text(text, marks) => Run::Text(text, mark.on(marks)),
                        chip => chip,
                    }));
                }
                i += length;
                continue;
            }
            if let Some((label, target, length)) = link_at(i, Label::Link) {
                let label = unescape_brackets(label);
                let chip =
                    media_caption(&label).and_then(|caption| self.chip(target, caption, true));
                runs.push(chip.unwrap_or_else(|| {
                    let link = Some(trim(target).to_string());
                    Run::Text(
                        label,
                        Marks {
                            link,
                            ..Marks::default()
                        },
                    )
                }));
                i += length;
                continue;
            }
            let first = rest.chars().next().map_or(1, char::len_utf8);
            let end = next_token(rest, first);
            runs.push(Run::Text(rest[..end].into(), Marks::default()));
            i += end;
        }
        runs
    }

    fn chip(&mut self, target: &str, caption: &str, exact: bool) -> Option<Run> {
        let source = find_chip(self.chips, target, exact)?;
        let path = text_of(source, "archivePath").to_string();
        let mut chip = source.clone();
        chip.insert("type".into(), json!("chip"));
        chip.insert("id".into(), json!(self.id('n')));
        if text_of(source, "assetName").is_empty() {
            chip.insert("assetName".into(), json!(file_name(&path)));
        }
        let caption = match trim(caption) {
            "" => text_of(source, "caption").to_string(),
            caption => caption.to_string(),
        };
        chip.insert("caption".into(), json!(caption));
        for (key, default) in [("width", 640), ("height", 400), ("sizeBytes", 0)] {
            if chip.get(key).and_then(Value::as_f64).unwrap_or(0.0) <= 0.0 {
                chip.insert(key.into(), json!(default));
            }
        }
        let media = match text_of(source, "media") {
            "" => media_of(text_of(&chip, "assetName")),
            media => media,
        };
        // Only what is not an image says what it is.
        if media == "image" {
            chip.remove("media");
        } else {
            chip.insert("media".into(), json!(media));
            self.has_media = true;
        }
        Some(Run::Chip(Value::Object(chip)))
    }
}

/// In the order in which the editor looks for them.
const MARKS: [(&str, &str, Mark); 5] = [
    ("**", "**", Mark::Bold),
    ("~~", "~~", Mark::Strike),
    ("<u>", "</u>", Mark::Underline),
    ("`", "`", Mark::Code),
    ("*", "*", Mark::Italic),
];

#[derive(Clone, Copy, PartialEq)]
enum Mark {
    Bold,
    Strike,
    Underline,
    Italic,
    Code,
}

impl Mark {
    fn on(self, mut marks: Marks) -> Marks {
        match self {
            Mark::Bold => marks.bold = true,
            Mark::Strike => marks.strike = true,
            Mark::Underline => marks.underline = true,
            Mark::Italic => marks.italic = true,
            Mark::Code => marks.code = true,
        }
        marks
    }
}

/// `trim` and `\s` of JavaScript, which are not those of Unicode.
fn is_space(c: char) -> bool {
    c == '\u{FEFF}' || (c.is_whitespace() && c != '\u{85}')
}

fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// What `(.*)$` takes: nothing when a line separator is left inside.
fn one_line(text: &str) -> Option<&str> {
    (!text.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).then_some(text)
}

/// The text after at least one space.
fn after_spaces(text: &str) -> Option<&str> {
    let rest = text.trim_start_matches(is_space);
    (rest.len() < text.len()).then_some(rest)
}

fn is_divider(trimmed: &str) -> bool {
    trimmed.len() >= 3 && trimmed.bytes().all(|b| b == b'-')
}

fn is_table_rule(trimmed: &str) -> bool {
    trimmed
        .strip_prefix('|')
        .and_then(|rest| rest.strip_suffix('|'))
        .is_some_and(|rule| {
            !rule.is_empty()
                && rule
                    .chars()
                    .all(|c| matches!(c, '-' | ':' | '|') || is_space(c))
        })
}

fn heading(trimmed: &str) -> Option<(usize, &str)> {
    let text = trimmed.trim_start_matches('#');
    let level = trimmed.len() - text.len();
    let text = one_line(after_spaces(text)?)?;
    (1..=6).contains(&level).then_some((level, text))
}

struct ListItem<'a> {
    kind: &'static str,
    indent: usize,
    checked: Option<bool>,
    text: &'a str,
}

fn list_item(line: &str) -> Option<ListItem<'_>> {
    let item = line.trim_start_matches(is_space);
    let spaces = line[..line.len() - item.len()].chars().count();
    let indent = (spaces / 2).min(MAX_INDENT);
    let digits = item.trim_start_matches(|c: char| c.is_ascii_digit());
    if digits.len() < item.len() {
        let text = one_line(after_spaces(digits.strip_prefix('.')?)?)?;
        return Some(ListItem {
            kind: "numbered",
            indent,
            checked: None,
            text,
        });
    }
    let text = after_spaces(item.strip_prefix(['-', '*'])?)?;
    for (mark, checked) in [("[ ]", false), ("[x]", true), ("[X]", true)] {
        let text = text
            .strip_prefix(mark)
            .and_then(after_spaces)
            .and_then(one_line);
        if let Some(text) = text {
            return Some(ListItem {
                kind: "check",
                indent,
                checked: Some(checked),
                text,
            });
        }
    }
    Some(ListItem {
        kind: "bullet",
        indent,
        checked: None,
        text: one_line(text)?,
    })
}

fn quote(trimmed: &str) -> Option<&str> {
    let text = trimmed.strip_prefix('>')?;
    one_line(text.strip_prefix(is_space).unwrap_or(text))
}

fn continues_paragraph(trimmed: &str) -> bool {
    let starts_item = |text: Option<&str>| text.is_some_and(|text| text.starts_with(is_space));
    let digits = trimmed.trim_start_matches(|c: char| c.is_ascii_digit());
    let hashes = trimmed.trim_start_matches('#');
    !(trimmed.is_empty()
        || ((1..=6).contains(&(trimmed.len() - hashes.len())) && starts_item(Some(hashes)))
        || starts_item(trimmed.strip_prefix(['-', '*', '>']))
        || (digits.len() < trimmed.len() && starts_item(digits.strip_prefix('.')))
        || is_divider(trimmed)
        || trimmed.starts_with("```")
        || trimmed.starts_with('|'))
}

/// Cells between the bars; `\|` is a bar of the text.
fn table_cells(line: &str) -> Vec<String> {
    let row = trim(line);
    let row = row.strip_prefix('|').unwrap_or(row);
    let (mut cells, mut cell) = (Vec::new(), String::new());
    let mut chars = row.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => cell.extend(chars.next()),
            '|' if chars.peek().is_none() => {}
            '|' => cells.push(std::mem::take(&mut cell)),
            c => cell.push(c),
        }
    }
    cells.push(cell);
    cells
}

/// The expressions of the editor differ in what a backslash before `]` means.
#[derive(Clone, Copy, PartialEq)]
enum Label {
    /// `\\` is one escape, so a `]` after it closes. It may be empty.
    Image,
    /// Only a bracket can be escaped. It has some text.
    Link,
}

/// `[label](target)` at the start of `text`, with the length it takes, or how much was read to know
/// that there is none. An escaped `]` closes the label only if no later one does, as happens when a
/// regular expression goes back.
fn bracketed(text: &str, rules: Label) -> Result<(&str, &str, usize), usize> {
    let inner = &text[1..];
    let mut fallback = Err(text.len());
    for (end, _) in inner.match_indices(']') {
        let label = &inner[..end];
        let found = inner[end + 1..].strip_prefix('(').and_then(|after| {
            let close = after.find(')').filter(|&close| close > 0)?;
            let length = 1 + end + 2 + close + 1;
            (rules == Label::Image || end > 0).then_some((label, &after[..close], length))
        });
        let backslashes = end - label.trim_end_matches('\\').len();
        let is_escaped = match rules {
            Label::Image => backslashes % 2 == 1,
            Label::Link => backslashes > 0,
        };
        match found {
            Some(found) if is_escaped => fallback = Ok(found),
            Some(found) => return Ok(found),
            None if backslashes == 0 => return fallback.map_err(|_| end + 1),
            None => {}
        }
    }
    fallback
}

fn unescape_brackets(text: &str) -> String {
    text.replace("\\[", "[").replace("\\]", "]")
}

/// Caption of the link that `note.md` writes for a video or a sound, which has no Markdown of its own.
fn media_caption(label: &str) -> Option<&str> {
    ["Video", "Audio"]
        .iter()
        .find_map(|word| label.strip_prefix(word)?.strip_prefix(": "))
}

fn next_token(text: &str, from: usize) -> usize {
    text[from..]
        .char_indices()
        .map(|(at, _)| from + at)
        .find(|&at| {
            let rest = &text[at..];
            ["![", "~~", "<u>", "`", "*", "["]
                .iter()
                .any(|token| rest.starts_with(token))
        })
        .unwrap_or(text.len())
}

fn text_of<'a>(chip: &'a Map<String, Value>, key: &str) -> &'a str {
    chip.get(key).and_then(Value::as_str).unwrap_or("")
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// By its path or its name. Unless it has to be `exact`, the name at the end of `target` is enough.
fn find_chip<'a>(
    chips: &'a [Map<String, Value>],
    target: &str,
    exact: bool,
) -> Option<&'a Map<String, Value>> {
    let target = trim(target);
    let target = target.strip_prefix("./").unwrap_or(target);
    let find = |key: &str| {
        // The last one wins, as in the table of the editor.
        chips.iter().rev().find(|chip| {
            let path = text_of(chip, "archivePath");
            !path.is_empty()
                && !key.is_empty()
                && [path, file_name(path), text_of(chip, "assetName")].contains(&key)
        })
    };
    find(target).or_else(|| find(file_name(target)).filter(|_| !exact))
}

fn media_of(name: &str) -> &'static str {
    let extension = extension(name);
    if VIDEO_EXTS.contains(&extension.as_str()) {
        "video"
    } else if AUDIO_EXTS.contains(&extension.as_str()) {
        "audio"
    } else {
        "image"
    }
}

/// Editable Mermaid code of the chips in a block.
fn diagram_codes(block: &Value) -> Vec<String> {
    let cells = block["rows"].as_array().into_iter().flatten();
    let cells = cells.flat_map(|row| row.as_array().into_iter().flatten());
    cells
        .chain([&block["children"]])
        .flat_map(|runs| runs.as_array().into_iter().flatten())
        .map(|run| &run["diagram"])
        .filter(|diagram| diagram["kind"] == "mermaid" && diagram["version"] == 1)
        .filter_map(|diagram| Some(diagram["code"].as_str()?.to_string()))
        .collect()
}

/// Which diagram the fence at the start of `lines` repeats, and how many lines it takes. The fence
/// may be longer than three, because the code can have one inside.
fn repeated_diagram(diagrams: &[String], lines: &[&str]) -> Option<(usize, usize)> {
    let fence = trim(lines[0]).strip_suffix("mermaid")?;
    diagrams.iter().enumerate().find_map(|(known, code)| {
        let code: Vec<&str> = code.split('\n').collect();
        let end = lines.get(1 + code.len())?;
        (lines[1..].starts_with(&code) && trim(end) == fence).then_some((known, code.len() + 2))
    })
}

fn normalize(runs: Vec<Run>) -> Vec<Value> {
    let mut out: Vec<Run> = Vec::new();
    for run in runs {
        let Run::Text(text, mut marks) = run else {
            out.push(run);
            continue;
        };
        let text = text.replace(CHIP_CHAR, "");
        if text.is_empty() {
            continue;
        }
        marks.link = marks.link.filter(|link| is_safe_link(link));
        match out.last_mut() {
            Some(Run::Text(last, same)) if *same == marks => last.push_str(&text),
            _ => out.push(Run::Text(text, marks)),
        }
    }
    out.into_iter()
        .map(|run| match run {
            Run::Chip(chip) => chip,
            Run::Text(text, marks) => json!({
                "type": "text",
                "text": text,
                "bold": marks.bold,
                "italic": marks.italic,
                "underline": marks.underline,
                "strike": marks.strike,
                "code": marks.code,
                "link": marks.link,
            }),
        })
        .collect()
}

/// Only `http:`, `https:` and `mailto:`. It does not check every rule of an address: the editor
/// checks each link again with the parser of the browser when it opens the note.
fn is_safe_link(link: &str) -> bool {
    if link.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}') {
        return false;
    }
    let Some((scheme, rest)) = link.split_once(':') else {
        return false;
    };
    match scheme.to_ascii_lowercase().as_str() {
        "mailto" => true,
        "http" | "https" => has_host(rest.trim_start_matches(['/', '\\'])),
        _ => false,
    }
}

fn has_host(address: &str) -> bool {
    let authority = address.split(['/', '\\', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or("");
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port)) if !port.contains(']') => (name, port),
        _ => (host, ""),
    };
    let ipv6 = name
        .strip_prefix('[')
        .and_then(|name| name.strip_suffix(']'))
        .is_some_and(|ip| {
            ip.contains(':')
                && ip
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() || ":.".contains(c))
        });
    !name.is_empty()
        && (port.is_empty()
            || (port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok()))
        && (ipv6 || !name.contains([' ', '<', '>', '[', ']', '^', '|', ':']))
}
