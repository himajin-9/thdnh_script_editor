// Run-scoped siblings preserve the directory used by relative asset references.
// Only the generated names are written. Never follow a path from the WebView.
mod qualified;

use crate::{
    engine::Syntax,
    linked,
    session::{script, Plan},
    storage,
};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, String>;
const BAD: &str = "文字コードを判別できません。原稿を正しい文字コードで開いてください。";
const LIMIT: &str = "連携の上限（256ファイル、合計16 MiB、include 4096件）を超えました。";
const CHANGED: &str = "連携の準備中にファイルが変更されました。";
const VERSION: &str = "#ScriptVersion を確認してください。世代 4 対応を確認できない本体には、世代 3 互換の原稿だけを渡せます。";
const MAX: usize = 16 * 1024 * 1024;

#[cfg(windows)]
fn ansi(raw: &[u8]) -> Option<String> {
    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            page: u32,
            flags: u32,
            src: *const u8,
            len: i32,
            out: *mut u16,
            size: i32,
        ) -> i32;
    }
    let mut buf = vec![0u16; raw.len()];
    // Both buffers live for this call and input is bounded to 4 MiB. MB_ERR_INVALID_CHARS.
    let n = unsafe {
        MultiByteToWideChar(
            932,
            8,
            raw.as_ptr(),
            raw.len() as i32,
            buf.as_mut_ptr(),
            buf.len() as i32,
        )
    };
    if n <= 0 {
        return None;
    }
    String::from_utf16(&buf[..n as usize]).ok()
}
#[cfg(not(windows))]
fn ansi(_: &[u8]) -> Option<String> {
    None
}

fn decode(raw: &[u8]) -> Option<String> {
    if let Some(bytes) = raw.strip_prefix(&[255, 254]) {
        if bytes.len() % 2 != 0 {
            return None;
        }
        return String::from_utf16(
            &bytes
                .chunks_exact(2)
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )
        .ok();
    }
    if let Some(bytes) = raw.strip_prefix(&[239, 187, 191]) {
        return std::str::from_utf8(bytes).ok().map(str::to_owned);
    }
    std::str::from_utf8(raw)
        .ok()
        .map(str::to_owned)
        .or_else(|| ansi(raw))
}

// #315 ScriptEncoding::Prepare, without a manual override. The editor's
// preferred decoding for scanning includes is not evidence for a jump.
// Each physical file inherits the generation, never the parent's encoding.
fn saved_text(raw: &[u8], generation: u8) -> Option<String> {
    let wide = raw.starts_with(&[0xff, 0xfe]);
    let utf8_bom = raw.starts_with(&[0xef, 0xbb, 0xbf]);
    if raw.starts_with(&[0xfe, 0xff]) || !matches!(generation, 3 | 4) {
        return None;
    }
    if generation == 3 {
        // The compatibility reader ignores #ScriptEncoding. A UTF-8 BOM
        // would be part of its CP932 input, unlike the editor's view.
        return if wide || raw.is_ascii() {
            decode(raw)
        } else if utf8_bom {
            None
        } else {
            ansi(raw)
        };
    }
    const CP: &str = "#ScriptEncoding[CP932]";
    const UTF: &str = "#ScriptEncoding[UTF-8]";
    if wide || utf8_bom {
        let text = decode(raw)?;
        let line = text.split(['\r', '\n']).next()?.trim_matches([' ', '\t']);
        let body = &raw[if wide { 2 } else { 3 }..];
        if line == CP
            || wide && line == UTF
            || body.starts_with(&[0xff, 0xfe])
            || body.starts_with(&[0xef, 0xbb, 0xbf])
        {
            return None;
        }
        return Some(text);
    }
    // Stage has already rejected NUL and invalid input. Only the two
    // exact ASCII first lines are declarations. Later/invalid directives
    // reported by the engine also veto the link in Diagnostics::observed.
    if raw.is_ascii() {
        return decode(raw);
    }
    let first = raw.split(|c| matches!(c, b'\r' | b'\n')).next()?;
    match std::str::from_utf8(first)
        .unwrap_or("")
        .trim_matches([' ', '\t'])
    {
        CP => ansi(raw),
        UTF => std::str::from_utf8(raw).ok().map(str::to_owned),
        _ if !cfg!(windows) => None, // No strict CP932 decoder available.
        _ => match (std::str::from_utf8(raw).ok(), ansi(raw)) {
            (Some(utf), Some(cp)) if utf != cp => None,
            (Some(utf), _) => Some(utf.to_owned()),
            (None, cp) => cp,
        },
    }
}

fn spaces(s: &str, i: &mut usize) -> Result<()> {
    loop {
        while matches!(s.as_bytes().get(*i), Some(b' ' | b'\t')) {
            *i += 1
        }
        if !s[*i..].starts_with("/*") {
            return Ok(());
        }
        *i += 2;
        *i += s[*i..]
            .find("*/")
            .ok_or("ブロックコメントが閉じていません。")?
            + 2;
    }
}

// The v1 capability response has no generation field. Independently enforce
// the compatible subset on actual inputs, including unopened dependencies.
fn compatible_header(s: &str, first: &mut Option<u8>, extended: bool) -> Result<()> {
    let ws = [' ', '\t'];
    let Some(tail) = s.trim_start_matches(ws).strip_prefix("ScriptVersion") else {
        return Ok(());
    };
    if tail.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_') {
        return Ok(());
    }
    let (number, mut rest) = tail
        .split(['\r', '\n'])
        .next()
        .unwrap()
        .trim_start_matches(ws)
        .strip_prefix('[')
        .and_then(|v| v.split_once(']'))
        .ok_or(VERSION)?;
    let value = match number.trim_matches(ws).trim_start_matches('0') {
        "1" => 1,
        "2" => 2,
        "3" => 3,
        "4" if extended && first.is_none() => 4,
        _ => return Err(VERSION.into()),
    };
    if *first.get_or_insert(value) != value {
        return Err(VERSION.into());
    }
    loop {
        rest = rest.trim_start_matches(ws);
        if rest.is_empty() || rest.starts_with("//") {
            return Ok(());
        }
        let comment = rest.strip_prefix("/*").ok_or(VERSION)?;
        let Some((_, tail)) = comment.split_once("*/") else {
            return Ok(());
        };
        rest = tail;
    }
}

#[cfg(test)]
fn directives(s: &str, budget: &mut usize) -> Result<Vec<std::ops::Range<usize>>> {
    scan(s, budget, Syntax::Legacy).map(|input| input.spans)
}

// Adjacent *tokens* may belong to different files. Retain just the edges
// of each run between real includes, never an expanded copy of the script.
#[derive(Clone, Copy, Debug, Default)]
struct AssignmentSpan {
    nonempty: bool,
    begins_op: bool,
    ends_index: bool,
    indexed: bool,
    // Raw include substitution can join a sign in the caller to the '='
    // at byte zero of its child. Spaces or comments break this adjacency.
    starts_equal: bool,
    starts_include: bool,
    index_sign: bool,
    leading_sign: bool,
}

impl AssignmentSpan {
    fn token(&mut self, bytes: &[u8], before_include: bool) {
        if matches!(bytes[0], b'+' | b'-' | b'*' | b'/' | b'%' | b'^') {
            if bytes.get(1) == Some(&b'=') {
                self.indexed |= self.ends_index;
                self.begins_op |= !self.nonempty;
            } else if before_include {
                self.index_sign = self.ends_index;
                self.leading_sign = !self.nonempty;
            }
        }
        self.ends_index = bytes[0] == b']';
        self.nonempty = true;
    }

    // A possible empty span must preserve the preceding ']' as well.
    fn include_alternate(&mut self, other: Self) {
        self.nonempty &= other.nonempty;
        self.begins_op |= other.begins_op;
        self.ends_index |= other.ends_index;
        self.indexed |= other.indexed;
        self.starts_equal |= other.starts_equal;
        self.starts_include |= other.starts_include;
        self.index_sign |= other.index_sign;
        self.leading_sign |= other.leading_sign;
    }
}

// Raw #include substitution can complete an identifier (co + nst) or
// extend one (my + const). Store only the word at each exposed edge.
// A non-prefix can never become a keyword by appending more bytes.
#[derive(Debug, Default, PartialEq)]
struct ConstantWords {
    first: String,
    last: String,
    whole: bool,
    found: bool,
}
fn reserved(word: &str) -> bool {
    matches!(word, "const" | "enum")
}
impl ConstantWords {
    fn observe(&mut self, text: &str, begin: bool, end: bool) {
        let fragment = || {
            if text.len() > 5 {
                "?".to_owned()
            } else {
                text.to_owned()
            }
        };
        if begin {
            self.first = fragment();
            self.whole = end;
        } else if end {
            self.last = fragment();
        } else {
            self.found |= reserved(text);
        }
    }

    fn extend(&self, previous: &str) -> Option<String> {
        let mut current = previous.to_owned();
        current.push_str(&self.first);
        if self.found || !self.whole && reserved(&current) {
            return None;
        }
        if !self.whole {
            current.clone_from(&self.last);
        }
        if !"const".starts_with(&current) && !"enum".starts_with(&current) {
            current = "?".to_owned();
        }
        Some(current)
    }
}

#[derive(Debug)]
struct Scanned {
    spans: Vec<std::ops::Range<usize>>,
    declared: Option<u8>,
    has_do: bool,
    has_continue: bool,
    assignments: Vec<AssignmentSpan>,
    words: Vec<Vec<ConstantWords>>,
    qualified: Vec<Vec<qualified::Span>>,
}

// Both readers skip literals and comments. Only the preprocessor can
// add include edges, even when a header hides different text in the parser.
fn walk(s: &str, mut token: impl FnMut(usize, bool) -> Result<usize>) -> Result<()> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut leading = true;
    while i < b.len() {
        match b[i] {
            b'\r' | b'\n' => {
                leading = true;
                i += 1;
            }
            b' ' | b'\t' => i += 1,
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && !matches!(b[i], 10 | 13) {
                    i += 1
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                let start = i;
                i += s[i..]
                    .find("*/")
                    .ok_or("ブロックコメントが閉じていません。")?
                    + 2;
                leading |= s[start..i].contains(['\r', '\n']);
            }
            q @ (b'"' | b'\'') => {
                // The literal itself separates tokens. Its contents are opaque.
                token(i, leading)?;
                leading = false;
                i += 1;
                while i < b.len() && b[i] != q {
                    if b[i] == b'\\' {
                        i += 1
                    }
                    i += 1
                }
                i += 1;
            }
            _ => {
                i = token(i, leading)?;
                leading = false;
            }
        }
    }
    Ok(())
}

// Byte offsets refer to the UTF-8 working string. Preserve all line breaks.
fn scan(s: &str, budget: &mut usize, syntax: Syntax) -> Result<Scanned> {
    let extended = syntax != Syntax::Legacy;
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut first = None;
    let mut includes = HashMap::new();
    let mut runs = Vec::new();
    let mut start = 0;
    let check_keyword = extended && (s.contains("do") || s.contains("continue"));
    walk(s, |at, leading| {
        if b[at] != b'#' {
            return Ok(at + 1);
        }
        let mut i = at + 1;
        if leading {
            compatible_header(&s[i..], &mut first, extended).map_err(|e| {
                let line = s[..i].replace("\r\n", "\n").split(['\n', '\r']).count();
                let e = if extended {
                    "#ScriptVersion の指定または重複を確認してください。"
                } else {
                    &e
                };
                format!("{line} 行目　{e}")
            })?;
        }
        let mut name = i;
        spaces(s, &mut name)?;
        if !s[name..].starts_with("include")
            || s[name + 7..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        {
            return Ok(i);
        }
        i = name + 7;
        spaces(s, &mut i)?;
        if b.get(i) != Some(&b'"') {
            return Err("#include のパスは二重引用符で囲んでください。".into());
        }
        i += 1;
        let end = i + s[i..]
            .find('"')
            .ok_or("#include のパスが閉じていません。")?;
        *budget = budget.checked_sub(1).ok_or(LIMIT)?;
        out.push(i..end);
        includes.insert(at, end + 1);
        runs.push(start..at);
        start = end + 1;
        Ok(end + 1)
    })?;

    // ScriptParser::skip consumes ordinary # lines through EOL, even if a
    // quote or /* on that line spans the next line in the directive reader.
    // Keep multiline comments on genuine version headers and after includes.
    runs.push(start..b.len());
    let mut words: Vec<_> = runs
        .iter()
        .map(|run| {
            vec![ConstantWords {
                whole: run.is_empty(),
                ..Default::default()
            }]
        })
        .collect();
    let mut qualified: Vec<_> = runs
        .iter()
        .map(|run| vec![qualified::Span::new(run.start, syntax)])
        .collect();
    let mut has_do = false;
    let mut has_continue = false;
    let mut assignments = vec![AssignmentSpan::default(); out.len() + 1];
    assignments[0].starts_equal = s.starts_with('=');
    assignments[0].starts_include = includes.contains_key(&0);
    let mut part = 0;
    let word = |c: char| c == '_' || c.is_alphanumeric();
    walk(s, |i, leading| {
        while out.get(part).is_some_and(|span| span.end <= i) {
            part += 1;
        }
        if b[i] == b'#' {
            if let Some(end) = includes.get(&i) {
                return Ok(*end);
            }
            let header = s[i + 1..].trim_start_matches([' ', '\t']);
            if !leading
                || !header
                    .strip_prefix("ScriptVersion")
                    .is_some_and(|rest| rest.trim_start_matches([' ', '\t']).starts_with('['))
            {
                return Ok(s[i..].find(['\r', '\n']).map_or(b.len(), |n| i + n));
            }
            // The header's closing bracket isn't an index. Leave any
            // following multi-line comment to the ordinary scanner.
            if let Some(end) = b[i..].iter().position(|c| *c == b']') {
                return Ok(i + end + 1);
            }
        }
        if extended && !syntax.effect_wait() && s.is_char_boundary(i) {
            qualified[part][0].token(i, s[i..].chars().next().unwrap());
        }
        let before_include = b.get(i + 1) == Some(&b'#') && includes.contains_key(&(i + 1));
        assignments[part].token(&b[i..], before_include);
        if extended && s.is_char_boundary(i) && s[i..].starts_with(word) && !s[..i].ends_with(word)
        {
            let end = s[i..].find(|c| !word(c)).map_or(b.len(), |n| i + n);
            words[part][0].observe(&s[i..end], i == runs[part].start, end == runs[part].end);
        }
        if !check_keyword || (has_do && has_continue) {
            return Ok(i + 1);
        }
        if b[i..].starts_with(b"do") && !s[..i].ends_with(word) && !s[i + 2..].starts_with(word) {
            has_do = true;
        } else if b[i..].starts_with(b"continue")
            && !s[..i].ends_with(word)
            && !s[i + 8..].starts_with(word)
        {
            has_continue = true;
        }
        Ok(i + 1)
    })?;
    for (piece, range) in qualified.iter_mut().zip(&runs) {
        piece[0].gap(range.end);
    }
    Ok(Scanned {
        spans: out,
        declared: first.map(|n| n.max(3)),
        has_do,
        has_continue,
        assignments,
        words,
        qualified,
    })
}

struct Source {
    path: PathBuf,
    declared: Option<u8>,
    children: Vec<PathBuf>,
    unsafe_conversion: bool,
    has_do: bool,
    has_continue: bool,
    assignments: Vec<AssignmentSpan>,
    words: Vec<Vec<ConstantWords>>,
    qualified: Vec<Vec<qualified::Span>>,
}

// Physical files can be shared by a generation-4 stage and a generation-3
// player. Check both roots independently, even for a shared grandchild.
fn check_graph<'a>(
    graph: &'a HashMap<PathBuf, Source>,
    root: &'a Path,
    syntax: Syntax,
) -> Result<(u8, HashSet<&'a Path>)> {
    let generation = graph.get(root).ok_or(CHANGED)?.declared.unwrap_or(3);
    let mut visited = HashSet::new();
    // Depth first in expansion order, ignoring repeated includes per root.
    // Resume the caller after its child, carrying a possible trailing ']'.
    let mut pending = vec![(root, 0)];
    let mut after_index = false;
    let mut after_sign = false;
    let check_qualified = generation == 4 && !syntax.effect_wait();
    let mut states = vec![qualified::BOUNDARY];
    let unsupported_api = |file: &Path, requirement: &str| {
        format!("{}　世代 4 の {requirement} 対応の本体が必要です。本体を選び「起動して照会」を行ってください。", file.display())
    };
    let check_constants = generation == 4 && !syntax.constants();
    let mut pending_words = vec![String::new()];
    let unsupported = |path: &Path| {
        format!("{}　世代 4 の const・enum には L-03 対応の本体が必要です。本体を選び「起動して照会」を行ってください。", path.display())
    };
    while let Some((file, part)) = pending.pop() {
        if part == 0 && !visited.insert(file) {
            continue;
        }
        let source = graph.get(file).ok_or(CHANGED)?;
        if check_qualified {
            // Each decoding may have a different visible token stream.
            // Keep distinct unfinished names without multiplying paths.
            let mut next = Vec::new();
            for span in &source.qualified[part] {
                for previous in &states {
                    let state = span.apply(*previous);
                    if let Some(requirement) = state.requirement() {
                        return Err(unsupported_api(&source.path, requirement));
                    }
                    if !next.contains(&state) {
                        next.push(state);
                    }
                }
            }
            states = next;
        }
        if check_constants {
            let mut next = Vec::new();
            // At most the prefixes of const/enum, plus a non-matching word.
            for words in &source.words[part] {
                for previous in &pending_words {
                    let tail = words.extend(previous).ok_or_else(|| unsupported(file))?;
                    if !next.contains(&tail) {
                        next.push(tail);
                    }
                }
            }
            pending_words = next;
        }
        let span = source.assignments[part];
        if !syntax.indexed_compound()
            && (span.indexed || after_index && span.begins_op || after_sign && span.starts_equal)
        {
            return Err(format!("{}　単添字複合代入には世代 4 と L-05 前半対応の本体が必要です。本体を選び「起動して照会」を行ってください。", source.path.display()));
        }
        after_sign = span.index_sign
            || after_index && span.leading_sign
            || after_sign && span.starts_include;
        after_index = span.ends_index || after_index && !span.nonempty;
        if let Some(child) = source.children.get(part) {
            pending.push((file, part + 1));
            pending.push((child.as_path(), 0));
        }
        if part != 0 {
            continue;
        }
        if source.declared.is_some_and(|v| v != generation) {
            return Err(format!(
                "{}　#ScriptVersion が親の世代 {generation} と一致しません。",
                source.path.display()
            ));
        }
        if generation == 4 && source.unsafe_conversion {
            return Err(format!("{}　文字コードの指定または判別を確認してください。世代 4 の一時変換は中止しました。保存済みの原本で検査するには一時変換をオフにしてください。",source.path.display()));
        }
        if generation == 4 && source.has_do && !syntax.do_while() {
            return Err(format!("{}　世代 4 の do を検出しました。L-01 対応の本体を選び「起動して照会」を行ってください。", source.path.display()));
        }
        if generation == 4 && source.has_continue && !syntax.loop_continue() {
            return Err(format!("{}　世代 4 の continue を検出しました。L-02 対応の本体を選び「起動して照会」を行ってください。", source.path.display()));
        }
    }
    if check_qualified {
        if let Some(requirement) = states.into_iter().find_map(|state| state.at_eof(syntax)) {
            return Err(unsupported_api(&graph[root].path, requirement));
        }
    }
    if check_constants && pending_words.iter().any(|w| reserved(w)) {
        return Err(unsupported(root));
    }
    Ok((generation, visited))
}

fn resolve(plan: &Plan, from: &Path, name: &str) -> Result<(PathBuf, String)> {
    let bad = "本体または原稿フォルダ内の通常のスクリプトを指定してください。";
    let name = name.replace('\\', "/");
    if name.chars().any(char::is_control)
        || name.starts_with("//")
        || name.ends_with('/')
        || name.is_empty()
    {
        return Err(bad.into());
    }
    let relative = name.starts_with("./") || name.starts_with("../");
    let mut target = if relative {
        from.parent().ok_or(bad)?.to_owned()
    } else {
        plan.root.clone()
    };
    let mut operand = name.as_str();
    if name.contains(':') {
        operand = Path::new(&name)
            .strip_prefix(&plan.root)
            .ok()
            .and_then(Path::to_str)
            .ok_or(bad)?;
    }
    let operand = operand.trim_start_matches('/');
    if operand.contains(':') {
        return Err(bad.into());
    }
    for part in operand.split('/') {
        match part {
            "." => (),
            ".." => {
                if !target.pop() {
                    return Err(bad.into());
                }
            }
            "" => return Err(bad.into()),
            p => target.push(p),
        }
    }
    let under = |p: &Path| p.parent().is_some() && target.starts_with(p);
    if !(under(&plan.root)
        || plan.drafts[0].0.parent().is_some_and(under)
        || plan
            .game
            .as_ref()
            .and_then(|((player, _), _)| player.parent())
            .is_some_and(under))
        || !linked::local(&target)
        || !script(&target)
    {
        return Err(bad.into());
    }
    let prefix = operand
        .rsplit_once('/')
        .map_or(String::new(), |(dir, _)| format!("{dir}/"));
    Ok((target, prefix))
}

struct CopyFile {
    path: PathBuf,
    identity: String,
    guard: Option<File>,
}
impl Drop for CopyFile {
    fn drop(&mut self) {
        self.guard.take();
        if storage::plain(&self.path)
            && File::open(&self.path)
                .ok()
                .and_then(|f| storage::identity(&f).ok())
                .is_some_and(|(id, single)| single && id == self.identity)
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[derive(Default)]
pub struct Stage {
    files: Vec<CopyFile>,
    pub aliases: Vec<(PathBuf, PathBuf)>,
    pub player: Option<PathBuf>,
}
impl Stage {
    #[cfg(test)]
    pub fn prepare(plan: &Plan) -> Result<Option<Self>> {
        Self::prepare_for(plan, false)
    }
    #[cfg(test)]
    pub fn prepare_for(plan: &Plan, extended: bool) -> Result<Option<Self>> {
        Self::prepare_scoped(
            plan,
            if extended {
                Syntax::Generations
            } else {
                Syntax::Legacy
            },
            None,
        )
    }

    pub fn prepare_scoped(
        plan: &Plan,
        syntax: Syntax,
        snapshot: Option<&mut linked::Snapshot>,
    ) -> Result<Option<Self>> {
        Self::collect(plan, plan.texts.as_deref(), syntax, snapshot)
            .map(|stage| plan.texts.is_some().then_some(stage))
    }

    #[cfg(test)]
    fn build(plan: &Plan, texts: &[String]) -> Result<Self> {
        Self::collect(plan, Some(texts), Syntax::Legacy, None)
    }

    fn collect(
        plan: &Plan,
        texts: Option<&[String]>,
        syntax: Syntax,
        mut snapshot: Option<&mut linked::Snapshot>,
    ) -> Result<Self> {
        let extended = syntax != Syntax::Legacy;
        if texts.is_some_and(|t| {
            t.len() != plan.drafts.len() || t.iter().map(String::len).sum::<usize>() > MAX
        }) {
            return Err(LIMIT.into());
        }
        let mut stage = Self::default();
        let mut seen = HashMap::new();
        let mut queue = Vec::new();
        let mut schedule =
            |path: &Path, queue: &mut Vec<(PathBuf, PathBuf, String)>| -> Result<PathBuf> {
                if !linked::local(path) || !script(path) {
                    return Err("原稿のパスが不正です。".into());
                }
                let (stamp, _) =
                    storage::folder_info(path).map_err(|e| format!("{}　{e}", path.display()))?;
                if let Some(copy) = seen.get(&stamp) {
                    return Ok(PathBuf::clone(copy));
                }
                if seen.len() >= 256 {
                    return Err(LIMIT.into());
                }
                let copy = if texts.is_some() {
                    path.with_file_name(format!("ph3-{}-{}.txt", plan.id, seen.len()))
                } else {
                    path.to_owned()
                };
                if !linked::local(&copy) {
                    return Err("一時ファイルのパスが長すぎます。".into());
                }
                seen.insert(stamp.clone(), copy.clone());
                queue.push((copy.clone(), path.to_owned(), stamp));
                Ok(copy)
            };
        let mut total = 0;
        let mut budget = 4096;
        let root = schedule(&plan.drafts[0].0, &mut queue)?;
        let mut graph = HashMap::new();
        if let Some((player, _)) = &plan.game {
            stage.player = Some(schedule(&player.0, &mut queue)?)
        }

        let mut pending = Vec::new();
        let mut saved = Vec::new();
        let mut cursor = 0;
        while let Some((copy, src, expected)) = queue.get(cursor).cloned() {
            cursor += 1;
            let (stamp, raw) =
                storage::read(&src).map_err(|e| format!("{}　{e}", src.display()))?;
            if stamp != expected {
                return Err(CHANGED.into());
            }
            let text = if let (Some(texts), Some(i)) =
                (texts, plan.drafts.iter().position(|d| d.1 == stamp))
            {
                texts[i].clone()
            } else {
                decode(&raw).ok_or_else(|| format!("{}　{BAD}", src.display()))?
            };
            if text.contains('\0') || text.starts_with('\u{feff}') {
                return Err(format!("{}　{BAD}", src.display()));
            }
            let Scanned {
                spans,
                declared,
                mut has_do,
                mut has_continue,
                mut assignments,
                mut words,
                mut qualified,
            } = scan(&text, &mut budget, syntax).map_err(|e| format!("{}　{e}", src.display()))?;
            let mut children = Vec::new();
            // A CP932 trail byte can look like an escape in UTF-8. Do not
            // choose between conflicting declarations or paths for a raw run.
            if texts.is_none()
                && !raw.is_ascii()
                && !raw.starts_with(&[255, 254])
                && !raw.starts_with(&[239, 187, 191])
                && std::str::from_utf8(&raw).is_ok()
            {
                if let Some(other) = ansi(&raw).filter(|s| s != &text) {
                    let alternate = scan(&other, &mut 4096, syntax)
                        .map_err(|e| format!("{}　{e}", src.display()))?;
                    has_do |= alternate.has_do;
                    has_continue |= alternate.has_continue;
                    for (run, other) in qualified.iter_mut().zip(alternate.qualified) {
                        if *run != other {
                            run.extend(other);
                        }
                    }
                    for (run, other) in words.iter_mut().zip(alternate.words) {
                        if *run != other {
                            run.extend(other);
                        }
                    }
                    for (span, other) in assignments.iter_mut().zip(alternate.assignments) {
                        span.include_alternate(other);
                    }
                    if declared != alternate.declared
                        || spans
                            .iter()
                            .map(|r| &text[r.clone()])
                            .ne(alternate.spans.into_iter().map(|r| &other[r]))
                    {
                        return Err(format!("{}　{BAD}", src.display()));
                    }
                }
            }
            let mut result = String::new();
            let mut last = 0;
            for span in spans {
                let name = &text[span.clone()];
                let (path, prefix) = resolve(plan, &src, name)
                    .map_err(|e| format!("{}　#include {name}　{e}", src.display()))?;
                let child = schedule(&path, &mut queue)?;
                children.push(child.clone());
                if texts.is_none() {
                    continue;
                }
                result.push_str(&text[last..span.start]);
                result.push_str(&prefix);
                result.push_str(child.file_name().unwrap().to_str().unwrap());
                last = span.end;
            }
            // Never silently convert an ambiguous unopened dependency to
            // UTF-16, or make a generation-4 encoding directive contradict
            // the BOM. Raw input remains subject to the engine's 10-C checks.
            let unsafe_conversion = extended
                && texts.is_some()
                && (text
                    .trim_start_matches([' ', '\t'])
                    .starts_with("#ScriptEncoding")
                    || (!plan.drafts.iter().any(|d| d.1 == stamp)
                        && !raw.is_ascii()
                        && !raw.starts_with(&[255, 254])
                        && !raw.starts_with(&[239, 187, 191])
                        && std::str::from_utf8(&raw).is_ok()
                        && ansi(&raw).is_some_and(|s| s != text)));
            graph.insert(
                copy.clone(),
                Source {
                    path: src.clone(),
                    declared,
                    children,
                    unsafe_conversion,
                    has_do,
                    has_continue,
                    assignments,
                    words,
                    qualified,
                },
            );
            if texts.is_some() {
                result.push_str(&text[last..]);
            }
            total += raw.len().max(result.len());
            if total > MAX {
                return Err(LIMIT.into());
            }

            if texts.is_some() {
                if let Some(sources) = snapshot.as_deref_mut() {
                    // The engine sees our UTF-16LE copy. Compare the editor
                    // text before rewriting include filenames.
                    sources.capture(&copy, &src, stamp, &raw, &text);
                }
                pending.push((copy, result));
            } else if snapshot.is_some() {
                // Keep only the bounded launch bytes until both roots have
                // been walked. Never reread a different input to bind a log.
                saved.push((copy, src, stamp, raw));
            }
        }
        let mut roots = vec![check_graph(&graph, &root, syntax)?];
        if let Some(player) = &stage.player {
            roots.push(check_graph(&graph, player, syntax)?);
        }
        if let Some(sources) = snapshot {
            for (copy, src, stamp, raw) in saved {
                let mut views = roots
                    .iter()
                    .filter(|(_, paths)| paths.contains(copy.as_path()))
                    .map(|(generation, _)| saved_text(&raw, *generation));
                if let Some(Some(text)) = views.next() {
                    if views.all(|other| other.as_ref() == Some(&text)) {
                        sources.capture(&copy, &src, stamp, &raw, &text);
                    }
                }
            }
        }
        for (_, src, stamp) in &queue {
            if storage::folder_info(src).map_err(|_| CHANGED)?.0 != *stamp {
                return Err(CHANGED.into());
            }
        }
        // No filesystem writes until the entire graph is resolved.
        for (path, text) in pending {
            let err = || {
                format!(
                    "一時ファイルを新規作成できません。書き込み権限を確認してください。 {}",
                    path.display()
                )
            };
            if !path.parent().is_some_and(storage::plain) {
                return Err(err());
            }
            let mut file = File::options()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|_| err())?;
            let identity = storage::identity(&file)?.0;
            stage.files.push(CopyFile {
                path: path.clone(),
                identity: identity.clone(),
                guard: None,
            });
            let bytes: Vec<_> = std::iter::once(0xfeff)
                .chain(text.encode_utf16())
                .flat_map(u16::to_le_bytes)
                .collect();
            file.write_all(&bytes).map_err(|_| err())?;
            drop(file);
            let mut options = File::options();
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                options.share_mode(1).custom_flags(0x00200000);
            }
            let handle = options.read(true).open(&path).map_err(|_| err())?;
            if storage::identity(&handle)? != (identity, true) {
                return Err(CHANGED.into());
            }
            stage.files.last_mut().unwrap().guard = Some(handle);
        }
        for (copy, src, stamp) in queue {
            if storage::folder_info(&src)?.0 != stamp {
                return Err(CHANGED.into());
            }
            stage.aliases.push((copy, src));
        }
        Ok(stage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::fixture;
    fn plan(root: &Path) -> Plan {
        let path = root.join("main.txt");
        fs::write(&path, "original").unwrap();
        Plan {
            root: root.into(),
            id: "test".into(),
            game: None,
            log: root.join("log.jsonl"),
            texts: None,
            drafts: vec![(path.clone(), storage::stamp(&path).unwrap())],
        }
    }
    fn read(p: &Path) -> String {
        let raw = fs::read(p).unwrap();
        assert!(raw.starts_with(&[255, 254]));
        decode(&raw).unwrap()
    }

    #[test]
    fn saved_diagnostic_text_respects_bom_and_strict_first_line() {
        let utf = "\t#ScriptEncoding[UTF-8] \r©";
        let cp = "#ScriptEncoding[CP932]\r\n©";
        let wide = |s: &str| {
            std::iter::once(0xfeffu16)
                .chain(s.encode_utf16())
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>()
        };
        let bom = |s: &str| format!("\u{feff}{s}").into_bytes();
        assert_eq!(saved_text(utf.as_bytes(), 4).as_deref(), Some(utf));
        assert_eq!(saved_text(&bom(utf), 4).as_deref(), Some(utf));
        assert_eq!(saved_text(&wide("©"), 4).as_deref(), Some("©"));
        assert_eq!(saved_text(&wide(cp), 3).as_deref(), Some(cp));
        for invalid in [
            bom(cp),
            wide(cp),
            wide(utf),
            bom("\u{feff}x"),
            b"#ScriptEncoding[UTF-8]\n\x82\xa0".to_vec(),
        ] {
            assert!(saved_text(&invalid, 4).is_none());
        }
        assert!(saved_text(&bom(utf), 3).is_none());
        assert!(saved_text("©".as_bytes(), 4).is_none());
        assert!(saved_text("#ScriptEncoding[UTF-8] //\n©".as_bytes(), 4).is_none());
        assert!(saved_text("// #ScriptEncoding[UTF-8]\n©".as_bytes(), 4).is_none());
        #[cfg(windows)]
        {
            assert_eq!(saved_text(cp.as_bytes(), 4).unwrap(), cp.replace('©', "ﾂｩ"));
            assert_eq!(
                saved_text(utf.as_bytes(), 3).unwrap(),
                utf.replace('©', "ﾂｩ")
            );
            assert_eq!(saved_text(b"\x82\xa0", 4).as_deref(), Some("あ"));
            assert_eq!(saved_text("あ".as_bytes(), 4).as_deref(), Some("あ"));
            assert!(saved_text("#ScriptEncoding[CP932]\nあ".as_bytes(), 4).is_none());
        }
    }

    #[test]
    fn v1_gate_recognizes_only_real_declarations() {
        for ok in [
            "#ScriptVersioned[4]\r\nlet x=1; #ScriptVersion[4]",
            "# ScriptVersion [ 0003 ] /*\r#ScriptVersion[4]\n*/\r#ScriptVersion[3]",
            "#Title[\"#ScriptVersion[4]\"]\n/* */ #ScriptVersion[02] // old",
            "let s=\"quote\\\"\n#ScriptVersion[4]\n\";\r#ScriptVersion[1]",
        ] {
            assert!(directives(ok, &mut 4096).unwrap().is_empty());
        }
        for bad in [
            "#ScriptVersion[4]",
            "/* lead */ # ScriptVersion [ 004 ]",
            "let x=1; /*\r\n*/#ScriptVersion[4]",
            "#ScriptVersion[4294967300]",
            "#ScriptVersion[3] /**/ extra",
            "#ScriptVersion[3]\r#ScriptVersion[1]",
            "#ScriptVersion[+3]",
            "#ScriptVersion[0]",
            "#ScriptVersion[]",
        ] {
            let line = if bad.contains(['\r', '\n']) { 2 } else { 1 };
            assert_eq!(
                directives(bad, &mut 4096).unwrap_err(),
                format!("{line} 行目　{VERSION}")
            );
        }
    }

    #[test]
    fn v1_refuses_unopened_and_unsaved_children_and_independent_player_before_writing() {
        let dir = fixture("profiles", "dummy");
        let mut plan = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            let stamp = storage::stamp(&path).unwrap();
            (path, stamp)
        };
        let root = "#include \"./sub.txt\"\r#ScriptVersion[03]";
        let four = "#ScriptVersion[4]";
        plan.drafts[0] = file("main.txt", root);
        file("sub.txt", "#include \"./leaf.txt\"");
        let (leaf, _) = file("leaf.txt", four);
        let refused = |p: &Plan| {
            assert!(Stage::prepare(p).err().unwrap().contains(VERSION));
            assert!(!dir.0.join("ph3-test-0.txt").exists());
            assert!(!p.log.exists());
        };
        refused(&plan);
        plan.texts = Some(vec![root.into()]);
        refused(&plan);
        assert_eq!(fs::read_to_string(&leaf).unwrap(), four);
        plan.drafts.push(file("leaf.txt", "// old"));
        plan.texts = Some(vec![root.into(), four.into()]);
        refused(&plan);
        plan.texts = None;
        assert!(Stage::prepare(&plan).unwrap().is_none());
        plan.game = Some((file("player.txt", four), file("config.dat", "config")));
        refused(&plan);
        plan.texts = Some(vec![root.into(), "// old".into()]);
        refused(&plan);
        assert_eq!(fs::read_to_string(&leaf).unwrap(), "// old");
        assert_eq!(fs::read_to_string(&plan.drafts[0].0).unwrap(), root);
    }
    #[test]
    fn do_keyword_needs_both_generation_and_l01_before_writing() {
        let dir = fixture("do-while", "dummy");
        let mut p = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let root = "#include \"./nested.txt\"";
        let four = format!("#ScriptVersion[4]\r\n{root}");
        let old = "function do(x) { return x; } let a = do(1);";
        let body = "do/**/{} while(false);";
        file("nested.txt", "#include \"./leaf.txt\"");
        let refused = |plan: &Plan| {
            let err = Stage::prepare_for(plan, true).err().unwrap();
            assert!(err.contains("L-01") && err.contains("leaf.txt"), "{err}");
            assert!(!dir.0.join("ph3-test-0.txt").exists());
            assert!(!plan.log.exists());
        };
        for temporary in [false, true] {
            file("leaf.txt", old);
            for header in [
                "",
                "#ScriptVersion[1]\n",
                "#ScriptVersion[2]\n",
                "#ScriptVersion[3]\n",
            ] {
                let main = format!("{header}{root}");
                p.drafts[0] = file("main.txt", &main);
                p.texts = temporary.then(|| vec![main]);
                for syntax in [
                    Syntax::Legacy,
                    Syntax::Generations,
                    Syntax::DoWhile,
                    Syntax::DoWhileAndContinue,
                ] {
                    assert!(Stage::prepare_scoped(&p, syntax, None).is_ok());
                }
            }
            file("leaf.txt", body);
            p.game = Some((file("player.txt", &four), file("config.dat", "config")));
            refused(&p); // shared grandchild reached from the player only as generation 4
            p.game = None;
            p.drafts[0] = file("main.txt", &four);
            p.texts = temporary.then(|| vec![four.clone()]);
            refused(&p);
            assert!(Stage::prepare_scoped(&p, Syntax::DoWhile, None).is_ok());
            assert_eq!(fs::read_to_string(dir.0.join("leaf.txt")).unwrap(), body);
        }
        let safe =
            "DO doublet _do do2 変do do名 continue const enum Ťo // do\r\n/*do*/ \"do\" 'do'";
        assert!(!scan(safe, &mut 1, Syntax::Generations).unwrap().has_do);
        for prefix in ["#Title[\"Test\"] /*", "#Title[\"Test\"] \""] {
            let text =
                format!("{prefix}\n#include \"./private.txt\"\ndo {{}} while(false);\n// */ \"");
            let parsed = scan(&text, &mut 1, Syntax::Generations).unwrap();
            assert!(parsed.has_do);
            assert!(parsed.spans.is_empty());
        }
        for prefix in ["#ScriptVersion[4]", "#include \"do.txt\""] {
            let text = format!("{prefix} /*\ndo {{}} while(false);\n*/");
            assert!(!scan(&text, &mut 1, Syntax::Generations).unwrap().has_do);
        }
        p.drafts.push(file("leaf.txt", "let DO = 1;"));
        p.texts = Some(vec![four, body.into()]);
        refused(&p);
        p.texts = None;
        assert!(Stage::prepare_for(&p, true).is_ok());
    }

    #[test]
    fn indexed_assignment_requires_verified_syntax_on_each_root() {
        let dir = fixture("indexed", "dummy");
        let mut p = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let refused = |p: &Plan, syntax| {
            let error = Stage::prepare_scoped(p, syntax, None).err().unwrap();
            assert!(error.contains("L-05"), "{error}");
            assert!(!p.log.exists());
            assert!(!dir.0.join("ph3-test-0.txt").exists());
        };
        let include = "#include \"./child.txt\"";
        let four = format!("#ScriptVersion[4]\n{include}");
        let safe = "let a=[1]; a[0]=2; let x=a[0]; x+=1; // ]+=\nlet s=\"]%=\";";
        let bad = "a[0] /* same element */\r\n^=2;";
        file("child.txt", "#include \"./leaf.txt\"");
        for temporary in [false, true] {
            file("leaf.txt", safe);
            p.drafts[0] = file("main.txt", &four);
            p.texts = temporary.then(|| vec![four.clone()]);
            for syntax in [
                Syntax::Generations,
                Syntax::DoWhile,
                Syntax::DoWhileAndContinue,
            ] {
                assert!(Stage::prepare_scoped(&p, syntax, None).is_ok());
            }

            file("leaf.txt", bad);
            for syntax in [
                Syntax::Generations,
                Syntax::DoWhile,
                Syntax::DoWhileAndContinue,
            ] {
                refused(&p, syntax);
            }
            assert!(Stage::prepare_scoped(&p, Syntax::IndexedCompound, None).is_ok());
            assert_eq!(fs::read_to_string(dir.0.join("leaf.txt")).unwrap(), bad);
            p.drafts[0] = file("main.txt", safe);
            p.texts = temporary.then(|| vec![safe.into()]);
            p.game = Some((file("player.txt", &four), file("config.dat", "config")));
            refused(&p, Syntax::DoWhileAndContinue);
            p.game = None;
            p.drafts[0] = file("main.txt", include);
            p.texts = temporary.then(|| vec![include.into()]);
            refused(&p, Syntax::Legacy);
        }
        p.drafts[0] = file("main.txt", &four);
        p.drafts.push(file("leaf.txt", safe));
        p.texts = Some(vec![four, bad.into()]);
        refused(&p, Syntax::DoWhileAndContinue);
        p.texts = None;
        assert!(Stage::prepare_scoped(&p, Syntax::DoWhileAndContinue, None).is_ok());
    }

    #[test]
    fn indexed_assignment_follows_expanded_tokens_without_joining_operator_bytes() {
        let dir = fixture("indexed-split", "dummy");
        let mut p = plan(&dir.0);
        let child = "#include \"./child.txt\"";
        let other = "#include \"./other.txt\"";
        fs::write(dir.0.join("other.txt"), "/* ] = */").unwrap();
        fs::write(dir.0.join("rhs.txt"), "=2;").unwrap();
        let cases = [
            (format!("a[0]\n{child}"), "/*x*/ +=1;", true),
            (format!("{child}\n// split\n-=2;"), "a[b[0]]", true),
            (format!("a[i]\n{child}\n*=2;"), "/* comment */", true),
            (format!("{child}\n{other}\n{child}\n/=2;"), "x; a[i]", true),
            (
                format!("{child}\n%=2;"),
                "a[i]\n#include \"./other.txt\"",
                true,
            ),
            (format!("{child}\n^=2;"), "a[i] // tail", true),
            (format!("{child}\n+= 1;"), "a[i]; n", false),
            (format!("a[i]\n{child}\n+=1;"), "=0; x", false),
            (format!("a[i]\n{child}\n=2;"), "+", false),
            (format!("a[0]+{child}"), "=2;", true),
            (format!("a[0]/{child}"), "=2;", true),
            (format!("a[0]%{child}"), "#include \"./rhs.txt\"", true),
            (format!("a[i]\n{child}"), "^#include \"./rhs.txt\"", true),
            (format!("a[0]+ {child}"), "=2;", false),
            (format!("a[0]+{child}"), " =2;", false),
            (format!("x=a[0]+{child}"), "2;", false),
        ];
        for (root, body, reject) in cases {
            let main = format!("#ScriptVersion[4]\n{root}");
            fs::write(dir.0.join("child.txt"), body).unwrap();
            fs::write(&p.drafts[0].0, &main).unwrap();
            p.drafts[0].1 = storage::stamp(&p.drafts[0].0).unwrap();
            for temporary in [false, true] {
                p.texts = temporary.then(|| vec![main.clone()]);
                let outcome = Stage::prepare_scoped(&p, Syntax::DoWhileAndContinue, None);
                if reject {
                    let error = outcome.err().unwrap();
                    assert!(error.contains("L-05"), "{main}: {error}");
                } else {
                    assert!(outcome.is_ok(), "{main}");
                }
            }
        }
        for op in ["+=", "-=", "*=", "/=", "%=", "^="] {
            let text =
                format!("#Title[\"Test\"] /*\n#include \"./private.txt\"\na[i] {op}1;\n// */");
            let input = scan(&text, &mut 1, Syntax::Generations).unwrap();
            assert!(input.spans.is_empty() && input.assignments[0].indexed);
        }
        for text in [
            "#Title[\"]+=\"]",
            "#ScriptVersion[4] /*\na[i]+=1;\n*/",
            "x[0] // ]+=\n=3; x+=1;",
            "x[0] + = 1; /* ]-= */",
            "\"]\" +=1;",
            "x[0] \"\" +=1;",
            "x[0]+'='",
            "x[0] == 1",
        ] {
            assert!(
                !scan(text, &mut 1, Syntax::Generations).unwrap().assignments[0].indexed,
                "{text}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn indexed_assignment_in_explicit_cp932_survives_ambiguous_quotes() {
        let text = "#ScriptEncoding[CP932]\n#ScriptVersion[4]\nlet s=\"\u{481}\\\"; a[i]+=1; // \"";
        let other = ansi(text.as_bytes()).unwrap();
        assert!(!scan(text, &mut 1, Syntax::Generations).unwrap().assignments[0].indexed);
        assert!(
            scan(&other, &mut 1, Syntax::Generations)
                .unwrap()
                .assignments[0]
                .indexed
        );
        let dir = fixture("indexed-cp932", "dummy");
        let mut p = plan(&dir.0);
        let (file, stamp) = &mut p.drafts[0];
        fs::write(&*file, text).unwrap();
        *stamp = storage::stamp(file).unwrap();
        let error = Stage::prepare_scoped(&p, Syntax::DoWhileAndContinue, None)
            .err()
            .unwrap();
        assert!(error.contains("L-05"), "{error}");
        assert!(!p.log.exists());
        assert_eq!(fs::read(&p.drafts[0].0).unwrap(), text.as_bytes());
    }

    #[test]
    fn random_only_guards_whole_qualified_names_after_splicing() {
        let dir = fixture("random-edges", "dummy");
        let mut p = plan(&dir.0);
        for (first, second, last, blocked) in [
            ("R", "ando", "m::Real(0,1);", true),
            ("Random", "::I", "nt(1,2);", true),
            ("Random:", ":", "Real(1,2);", true),
            ("Random ", "/* x */ :: ", "Int(0,3);", true),
            ("Random", "", "::Real", true),
            ("Random::", "// hidden\n", "Int(0,1);", true),
            ("Random::", "", "Int2(0,1);", false),
            ("Random:", " ", ":Int(0,1);", false),
            ("Random:", "/**/", ":Int(0,1);", false),
            ("my", "Random", "::Real(0,1);", false),
            ("Ran ", "dom", "::Real(0,1);", false),
            ("Random ", "\"\"", "::Real(0,1);", false),
            ("", "let n=", "random::Int(1,2);", false),
            ("", "", "Random::real(0,1);", false),
            (
                "",
                "",
                "/* Random::Real */ let s=\"Random::Int\"; // Random::Real",
                false,
            ),
            (
                "",
                "",
                "let Random=1; function Real(x){return x;} let Int=Real(Random); rand(1,1);",
                false,
            ),
            ("", "", "#Title[\"Random::Int\"]\nMath::Sin(0);", false),
            ("", "", "#Title[\"x\"] /*\nRandom::Real(0,1);\n// */", true),
        ] {
            let main = format!("#ScriptVersion[4]\n{first}#include \"./part.txt\"");
            let middle = format!("{second}#include \"./end.txt\"");
            fs::write(dir.0.join("part.txt"), middle).unwrap();
            fs::write(dir.0.join("end.txt"), last).unwrap();
            let (file, stamp) = &mut p.drafts[0];
            fs::write(&*file, &main).unwrap();
            *stamp = storage::stamp(file).unwrap();
            for temp in [false, true] {
                p.texts = temp.then(|| vec![main.clone()]);
                let error = Stage::prepare_scoped(&p, Syntax::Constants, None).err();
                assert_eq!(
                    error.is_some(),
                    blocked,
                    "{first}/{second}/{last}: {error:?}"
                );
                if let Some(message) = error {
                    assert!(message.contains("A-01"), "{message}");
                }
                assert!(!p.log.exists());
                assert_eq!(fs::read_to_string(dir.0.join("end.txt")).unwrap(), last);
            }
        }
    }

    #[test]
    fn random_checks_each_root_and_unsaved_shared_child_before_writing() {
        check_shared_api(
            "random-shared",
            "Random::Int(1,2);",
            "A-01",
            Syntax::Constants,
            Syntax::Random,
        );
    }

    #[test]
    fn velocity_checks_each_root_and_unsaved_shared_child_before_writing() {
        check_shared_api(
            "velocity-shared",
            "Move::SetVelocity(-1,2,90);",
            "A-02",
            Syntax::Random,
            Syntax::Velocity,
        );
    }

    #[test]
    fn transform_checks_each_root_and_unsaved_shared_child_before_writing() {
        check_shared_api(
            "transform-shared",
            "Render::SetTransform(-1,1,2,3,1,1,1);",
            "A-03",
            Syntax::Velocity,
            Syntax::Transform,
        );
    }

    #[test]
    fn attack_checks_both_roots_and_unsaved_grandchildren_before_writing() {
        for (name, code) in [
            ("attack-control", "System::SetPlayMode(\"run\");"),
            ("attack-owner", "Attack::EnableEndEvent();"),
            ("attack-value", "let ev = Attack::End;"),
        ] {
            check_shared_api(name, code, "B1", Syntax::Transform, Syntax::Attack);
        }
    }

    #[test]
    fn task_groups_check_both_roots_and_unsaved_grandchildren_before_writing() {
        for member in ["SetSpawnGroup", "StopGroup", "GetGroupCount", "EnableGroup"] {
            check_shared_api(
                member,
                &format!("Task::{member}(\"fire\");"),
                "B2",
                Syntax::Attack,
                Syntax::TaskGroups,
            );
        }
    }

    #[test]
    fn effect_wait_checks_both_roots_and_unsaved_grandchildren_before_writing() {
        check_shared_api(
            "effect-wait",
            "Attack::WaitForEffect(\"fx\", 30);",
            "B3",
            Syntax::TaskGroups,
            Syntax::EffectWait,
        );
    }

    fn check_shared_api(
        name: &str,
        code: &str,
        requirement: &str,
        previous: Syntax,
        supported: Syntax,
    ) {
        let dir = fixture(name, "dummy");
        let mut p = plan(&dir.0);
        let put = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let shared = "#include \"./part.txt\"";
        let new = format!("#ScriptVersion[4]\n{shared}");
        put("part.txt", "#include \"./end.txt\"");
        put("end.txt", code);
        let refused = |p: &Plan, syntax| {
            let error = Stage::prepare_scoped(p, syntax, None).err().unwrap();
            assert!(error.contains(requirement), "{error}");
            assert!(!p.log.exists());
            assert!(!dir.0.join("ph3-test-0.txt").exists());
            assert!(!dir.0.join("ph3-test-1.txt").exists());
        };
        for temp in [false, true] {
            for (main, player) in [(shared, new.as_str()), (new.as_str(), shared)] {
                p.drafts[0] = put("main.txt", main);
                p.texts = temp.then(|| vec![main.to_owned()]);
                p.game = Some((put("player.txt", player), put("config.dat", "config")));
                for syntax in [
                    Syntax::Generations,
                    Syntax::DoWhile,
                    Syntax::DoWhileAndContinue,
                    Syntax::IndexedCompound,
                    Syntax::Constants,
                ] {
                    refused(&p, syntax);
                }
                if previous.random() {
                    refused(&p, Syntax::Random);
                }
                if previous.velocity() {
                    refused(&p, Syntax::Velocity);
                }
                if previous.transform() {
                    refused(&p, Syntax::Transform);
                }
                if previous.attack() {
                    refused(&p, Syntax::Attack);
                }
                if previous.task_groups() {
                    refused(&p, Syntax::TaskGroups);
                }
                assert!(Stage::prepare_scoped(&p, supported, None).is_ok());
                assert_eq!(fs::read_to_string(dir.0.join("end.txt")).unwrap(), code);
            }
        }
        p.game = None;
        p.drafts.push(put("end.txt", "rand(1,1);"));
        p.texts = Some(vec![new, code.into()]);
        refused(&p, previous);
        p.texts = None;
        assert!(Stage::prepare_scoped(&p, previous, None).is_ok());
        assert_eq!(
            fs::read_to_string(dir.0.join("end.txt")).unwrap(),
            "rand(1,1);"
        );
    }

    #[test]
    fn velocity_only_guards_complete_calls_and_names_even_after_random() {
        check_edges(
            "velocity-edges",
            Syntax::Random,
            "A-02",
            &[
                ("M", "ov", "e::SetVelocity(-1,0,0);", true),
                ("Move:", ":", "SetVelocity(-1,2,90);", true),
                ("Move /*x*/", " :: ", "SetVelocity", true),
                ("Move::Set", "Velo", "city(-1,0,0);", true),
                ("Random::Real(0,1); Move::", "", "SetVelocity(1,2,3);", true),
                ("", "Random::Int(0,1);", "Move::SetVelocity(-1,2,3);", true),
                ("Move:", " ", ":SetVelocity(-1,2,90);", false),
                ("Move:", "/**/", ":SetVelocity(-1,2,90);", false),
                ("Move", "\"\"", "::SetVelocity(-1,2,90);", false),
                ("Mo", " ", "ve::SetVelocity(-1,2,3);", false),
                ("my", "Move", "::SetVelocity(-1,2,3);", false),
                ("Move::Set", "Velocity", "_2(-1,2,3);", false),
                (
                    "",
                    "",
                    "let Move=2; function SetVelocity(x){return x;} SetVelocity(Move);",
                    false,
                ),
                (
                    "",
                    "",
                    "Random::Real(0,1); Move::Real(0,1); Random::SetVelocity(-1,0,1);",
                    false,
                ),
                (
                    "",
                    "",
                    "move::SetVelocity(-1,0,0); Move::setVelocity(-1,0,0);",
                    false,
                ),
                (
                    "",
                    "",
                    "/* Move::SetVelocity */ let s=\"Move::SetVelocity\"; // Move::SetVelocity",
                    false,
                ),
                (
                    "",
                    "",
                    "#Title[\"Move::SetVelocity\"]\nObjMove_SetSpeed(-1,0);",
                    false,
                ),
            ],
        );
    }

    #[test]
    fn transform_guard_coexists_with_random_and_velocity() {
        check_edges("transform-edges", Syntax::Velocity, "A-03", &[
            ("R", "en", "der::SetTransform(-1,1,2,3,4,5,6);", true),
            ("Render:", ":", "SetTransform(-1,1,2,3,4,5,6);", true),
            ("Render /*x*/", " :: ", "SetTransform", true),
            ("Render::Set", "Tran", "sform(-1,1,2,3,4,5,6);", true),
            ("Random::Real(0,1); Move::SetVelocity(-1,2,90); Render::", "", "SetTransform(-1,1,2,3,4,5,6);", true),
            ("", "Random::Int(0,1);", "Render::SetTransform(-1,1,2,3,4,5,6);", true),
            ("Render:", " ", ":SetTransform(1);", false),
            ("Render:", "/**/", ":SetTransform(1);", false),
            ("Render", "\"\"", "::SetTransform(1);", false),
            ("Ren", " ", "der::SetTransform(1);", false),
            ("my", "Render", "::SetTransform(1);", false),
            ("Render::Set", "Transform", "_2(1);", false),
            ("", "", "let Render=2; function SetTransform(x){return x;} SetTransform(Render);", false),
            ("", "", "Random::Real(0,1); Move::SetVelocity(-1,2,90); Render::Real(0,1); Move::SetTransform(1);", false),
            ("", "", "render::SetTransform(1); Render::setTransform(1);", false),
            ("", "", "/* Render::SetTransform */ let s=\"Render::SetTransform\"; // Render::SetTransform", false),
            ("", "", "#Title[\"Render::SetTransform\"]\nObjRender_SetPosition(-1,1,2,3); ObjRender_SetScaleXYZ(-1,1,2,3);", false),
        ]);
    }

    #[test]
    fn attack_guard_accepts_older_apis_and_rejects_only_the_complete_b1_names() {
        check_edges(
            "attack-edges",
            Syntax::Transform,
            "B1",
            &[
                ("let ev=Att", "ack:", ":End", true),
                ("System /* 1 */", ":: // 2\n", "SetPlayMode(\"run\");", true),
                ("Attack", "::GetEnd", "Destination();", true),
                (
                    "Render::SetTransform(-1,1,2,3,1,1,1);",
                    "System::",
                    "GetPlayMode();",
                    true,
                ),
                (
                    "Move::SetVelocity(-1,1,0);",
                    "Attack:",
                    ":HasNextAttack();",
                    true,
                ),
                (
                    "Random::Int(0,1); ",
                    "Attack /*x*/ :: ",
                    "IsLastAttack();",
                    true,
                ),
                ("System ", "Attack", "::EnableEndEvent();", true),
                ("Attack ", "System", "::GetPlayMode();", true),
                ("System:", "/* gap */", ":SetPlayMode(\"run\");", false),
                ("Attack", "\"\"", "::End;", false),
                ("Attack::En", " ", "d;", false),
                ("my", "Attack", "::GetEndReason();", false),
                ("System::Set", "PlayMode", "_2();", false),
                ("let ev=Attack::", "End", "2;", false),
                (
                    "",
                    "attack::End; Attack::end; System::End; Attack::GetPlayMode();",
                    "",
                    false,
                ),
                (
                    "",
                    "let Attack=1; let End=2; let System=3; function GetPlayMode(){return 2;}",
                    "",
                    false,
                ),
                (
                    "",
                    "/* Attack::End */ let text=\"System::GetPlayMode\"; // Attack::IsLastAttack()",
                    "",
                    false,
                ),
                (
                    "",
                    "#Title[\"Attack::End\"]\nSystem::PrivateName(); Attack::PrivateName();",
                    "",
                    false,
                ),
                (
                    "",
                    "Random::Real(0,1); Move::SetVelocity(-1,2,3); ",
                    "Render::SetTransform",
                    false,
                ),
            ],
        );
    }

    #[test]
    fn task_groups_distinguish_spliced_names_from_legacy_words_and_lookalikes() {
        check_edges(
            "task-edges",
            Syntax::Attack,
            "B2",
            &[
                ("Ta", "sk:", ":StopGroup(\"fire\");", true),
                (
                    "Task /* gap */",
                    ":: // 子\n",
                    "SetSpawnGroup(\"攻撃\");",
                    true,
                ),
                ("let ev=Attack::End;", "Task::Get", "GroupCount", true),
                (
                    "System::GetPlayMode(); Ta",
                    "sk :: Enable",
                    "Group(\"fire\");",
                    true,
                ),
                ("Task:", "/* gap */", ":StopGroup(\"a\");", false),
                ("Task::Stop", " ", "Group(\"a\");", false),
                ("my", "Task", "::StopGroup(\"a\");", false),
                ("let n=Task::", "GetGroupCount", "_2;", false),
                ("task", " Worker", " { yield; }", false),
                (
                    "",
                    "let Task=1; function StopGroup() { return Task; }",
                    "",
                    false,
                ),
                (
                    "",
                    "task::StopGroup(); Task::stopgroup(); Task::PrivateName();",
                    "",
                    false,
                ),
                (
                    "",
                    "/* Task::StopGroup */ let s=\"Task::GetGroupCount\"; // Task::EnableGroup",
                    "",
                    false,
                ),
                (
                    "Attack::EnableEndEvent();",
                    "let e=Attack::End;",
                    "System::GetPlayMode();",
                    false,
                ),
            ],
        );
    }

    #[test]
    fn effect_wait_is_distinct_from_the_earlier_attack_names_across_includes() {
        check_edges(
            "effect-edges",
            Syntax::TaskGroups,
            "B3",
            &[
                ("At", "tack:", ":WaitForEffect(\"fx\",1);", true),
                ("Attack /* a */", ":: // 子\n", "WaitForEffect", true),
                ("let end=Attack::End; ", "Attack::Wait", "ForEffect", true),
                (
                    "Task::SetSpawnGroup(\"fx\"); Att",
                    "ack :: WaitFor",
                    "Effect(\"fx\", 30);",
                    true,
                ),
                ("Attack:", "/* a */", ":WaitForEffect(\"fx\",1);", false),
                ("Attack::Wait", " ", "ForEffect(\"fx\",1);", false),
                ("前", "Attack", "::WaitForEffect(\"fx\",1);", false),
                ("Attack::WaitFor", "Effect", "s(\"a\",1);", false),
                (
                    "let Attack=1;",
                    " function WaitForEffect(n)",
                    "{return n;}",
                    false,
                ),
                (
                    "attack::WaitForEffect();",
                    "Attack::waitForEffect();",
                    "",
                    false,
                ),
                (
                    "Attack::GetEndReason();",
                    "Task::StopGroup(\"a\");",
                    "let e=Attack::End;",
                    false,
                ),
                (
                    "/* Attack::WaitForEffect */",
                    "let a=\"Attack::WaitForEffect\";",
                    "// Attack::WaitForEffect",
                    false,
                ),
            ],
        );
    }

    fn check_edges(
        name: &str,
        syntax: Syntax,
        requirement: &str,
        cases: &[(&str, &str, &str, bool)],
    ) {
        let dir = fixture(name, "dummy");
        let mut p = plan(&dir.0);
        for &(left, middle, right, blocked) in cases {
            let main = format!("#ScriptVersion[4]\n{left}#include \"./part.txt\"");
            let mid = format!("{middle}#include \"./last.txt\"");
            fs::write(dir.0.join("part.txt"), &mid).unwrap();
            fs::write(dir.0.join("last.txt"), right).unwrap();
            let (file, stamp) = &mut p.drafts[0];
            fs::write(&*file, &main).unwrap();
            *stamp = storage::stamp(file).unwrap();
            for temporary in [false, true] {
                p.texts = temporary.then(|| vec![main.clone()]);
                let err = Stage::prepare_scoped(&p, syntax, None).err();
                assert_eq!(err.is_some(), blocked, "{left}/{middle}/{right}: {err:?}");
                if let Some(error) = err {
                    assert!(error.contains(requirement), "{error}");
                }
                assert!(!p.log.exists());
                assert_eq!(fs::read_to_string(dir.0.join("part.txt")).unwrap(), mid);
                assert_eq!(fs::read_to_string(dir.0.join("last.txt")).unwrap(), right);
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn random_in_an_alternate_cp932_view_is_not_missed() {
        check_alternate(
            "random-cp932",
            "Random::Int(0,1);",
            "A-01",
            Syntax::Constants,
        );
    }

    #[cfg(windows)]
    #[test]
    fn velocity_in_an_alternate_cp932_view_is_not_missed() {
        check_alternate(
            "velocity-cp932",
            "Move::SetVelocity(-1,2,3);",
            "A-02",
            Syntax::Random,
        );
    }

    #[cfg(windows)]
    #[test]
    fn transform_in_an_alternate_cp932_view_is_not_missed() {
        check_alternate(
            "transform-cp932",
            "Render::SetTransform(-1,1,2,3,1,1,1);",
            "A-03",
            Syntax::Velocity,
        );
    }

    #[cfg(windows)]
    #[test]
    fn attack_constant_in_an_alternate_cp932_view_is_not_missed() {
        check_alternate(
            "attack-cp932",
            "let e=Attack::End;",
            "B1",
            Syntax::Transform,
        );
    }

    #[cfg(windows)]
    #[test]
    fn task_groups_in_an_alternate_cp932_view_are_not_missed() {
        check_alternate(
            "tasks-cp932",
            "Task::StopGroup(\"fire\");",
            "B2",
            Syntax::Attack,
        );
    }

    #[cfg(windows)]
    #[test]
    fn effect_wait_in_an_alternate_cp932_view_is_not_missed() {
        check_alternate(
            "effect-cp932",
            "Attack::WaitForEffect(\"fx\", 30);",
            "B3",
            Syntax::TaskGroups,
        );
    }

    #[cfg(windows)]
    fn check_alternate(name: &str, code: &str, requirement: &str, syntax: Syntax) {
        let dir = fixture(name, "dummy");
        let mut p = plan(&dir.0);
        let main =
            format!("#ScriptEncoding[CP932]\n#ScriptVersion[4]\nlet s=\"\u{481}\\\"; {code} // \"");
        let (file, stamp) = &mut p.drafts[0];
        fs::write(&*file, &main).unwrap();
        *stamp = storage::stamp(file).unwrap();
        assert_ne!(ansi(main.as_bytes()).unwrap(), main);
        let error = Stage::prepare_scoped(&p, syntax, None).err().unwrap();
        assert!(error.contains(requirement), "{error}");
        assert_eq!(fs::read(&p.drafts[0].0).unwrap(), main.as_bytes());
        assert!(!p.log.exists());
    }

    #[test]
    fn constants_follow_each_root_and_the_selected_draft() {
        let dir = fixture("constants", "dummy");
        let mut p = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let shared = "#include \"./nested.txt\"";
        let four = format!("#ScriptVersion[4]\n{shared}");
        file("nested.txt", "#include \"./leaf.txt\"");
        let old = "let enum=3; let const=enum; const++;";
        let code = "const K=2; enum { A=K,B };";
        let refused = |p: &Plan, syntax| {
            let error = Stage::prepare_scoped(p, syntax, None).err().unwrap();
            assert!(error.contains("L-03"), "{error}");
            assert!(!p.log.exists());
            assert!(!dir.0.join("ph3-test-0.txt").exists());
        };
        for temporary in [false, true] {
            file("leaf.txt", old);
            for version in [
                "",
                "#ScriptVersion[1]\n",
                "#ScriptVersion[2]\n",
                "#ScriptVersion[3]\n",
            ] {
                let main = format!("{version}{shared}");
                p.drafts[0] = file("main.txt", &main);
                p.texts = temporary.then(|| vec![main]);
                for syntax in [Syntax::Legacy, Syntax::IndexedCompound, Syntax::Constants] {
                    assert!(Stage::prepare_scoped(&p, syntax, None).is_ok());
                }
            }
            p.game = Some((file("player.txt", &four), file("config.dat", "config")));
            refused(&p, Syntax::IndexedCompound);
            p.game = None;
            p.drafts[0] = file("main.txt", &four);
            p.texts = temporary.then(|| vec![four.clone()]);
            for text in [
                code,
                "enum { Auto };",
                "#Title[\"Test\"] /*\nconst X=1;\n// */",
            ] {
                file("leaf.txt", text);
                for old in [
                    Syntax::Generations,
                    Syntax::DoWhile,
                    Syntax::DoWhileAndContinue,
                    Syntax::IndexedCompound,
                ] {
                    refused(&p, old);
                }
                assert!(Stage::prepare_scoped(&p, Syntax::Constants, None).is_ok());
                assert_eq!(fs::read_to_string(dir.0.join("leaf.txt")).unwrap(), text);
            }
        }
        p.drafts.push(file("leaf.txt", "let Const=1;"));
        p.texts = Some(vec![four, code.into()]);
        refused(&p, Syntax::IndexedCompound);
        p.texts = None;
        assert!(Stage::prepare_scoped(&p, Syntax::IndexedCompound, None).is_ok());
    }

    #[test]
    fn constants_respect_whole_words_across_include_edges() {
        let dir = fixture("word-edge", "dummy");
        let mut p = plan(&dir.0);
        for (prefix, child, blocked) in [
            ("co", "nst K=1;", true),
            ("en", "um { A };", true),
            ("", "const", true),
            ("co ", "nst K=1;", false),
            ("let my", "const = 1;", false),
            ("let con", "st2=1;", false),
            (
                "",
                "\u{feff}let Const=1; let _enum=2; let constant=3; let ţonst=0;",
                false,
            ),
            ("", "// enum\nlet x=\"const enum\"; /* const */", false),
            (
                "",
                "\u{feff}let enum2=1; let Enum=1; let constあ=2; let あenum=3;",
                false,
            ),
            ("", "do { continue; } while(false); const K=1;", true),
        ] {
            let text = format!("#ScriptVersion[4]\n{prefix}#include \"./nested.txt\"\n");
            fs::write(dir.0.join("nested.txt"), "#include \"./leaf.txt\"").unwrap();
            fs::write(dir.0.join("leaf.txt"), child).unwrap();
            let (path, stamp) = &mut p.drafts[0];
            fs::write(&*path, &text).unwrap();
            *stamp = storage::stamp(path).unwrap();
            for temporary in [false, true] {
                p.texts = temporary.then(|| vec![text.clone()]);
                let err = Stage::prepare_scoped(&p, Syntax::IndexedCompound, None).err();
                assert_eq!(err.is_some(), blocked, "{prefix}/{child} {err:?}");
                if let Some(e) = err {
                    assert!(e.contains("L-03"), "{e}");
                }
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn ambiguous_unmarked_constant_draft_still_requires_encoding_choice() {
        let dir = fixture("ambiguous-constant", "dummy");
        let mut p = plan(&dir.0);
        let main = "#ScriptVersion[4]\n#include \"./child.txt\"";
        let raw = "let Const=1; let _enum=2; let constant=3; let ţonst=0;";
        fs::write(dir.0.join("child.txt"), raw).unwrap();
        let (path, stamp) = &mut p.drafts[0];
        fs::write(&*path, main).unwrap();
        *stamp = storage::stamp(path).unwrap();
        p.texts = Some(vec![main.into()]);
        let error = Stage::prepare_scoped(&p, Syntax::Constants, None)
            .err()
            .unwrap();
        assert!(error.contains("文字コード"), "{error}");
        assert_eq!(fs::read(dir.0.join("child.txt")).unwrap(), raw.as_bytes());
    }

    #[cfg(windows)]
    #[test]
    fn constants_in_explicit_cp932_survive_an_ambiguous_quote() {
        let text =
            "#ScriptEncoding[CP932]\n#ScriptVersion[4]\nlet s=\"\u{481}\\\"; const X=1; // \"";
        let dir = fixture("constant-cp932", "dummy");
        let mut p = plan(&dir.0);
        let (path, stamp) = &mut p.drafts[0];
        fs::write(&*path, text).unwrap();
        *stamp = storage::stamp(path).unwrap();
        let error = Stage::prepare_scoped(&p, Syntax::IndexedCompound, None)
            .err()
            .unwrap();
        assert!(error.contains("L-03"), "{error}");
        assert!(!p.log.exists());
        assert_eq!(fs::read(&p.drafts[0].0).unwrap(), text.as_bytes());
    }

    #[test]
    fn continue_is_a_separate_gate_on_each_root_and_actual_text() {
        let dir = fixture("continue", "dummy");
        let mut p = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let shared = "#include \"./nested.txt\"";
        file("nested.txt", "#include \"./leaf.txt\"");
        let four = format!("#ScriptVersion[4]\n{shared}");
        let old = "function continue(x) { return x; } let a = continue(1);";
        let code = "do { continue/**/; } while (false);";
        let refused = |plan: &Plan, syntax| {
            let error = Stage::prepare_scoped(plan, syntax, None).err().unwrap();
            assert!(
                error.contains("L-02") && error.contains("leaf.txt"),
                "{error}"
            );
            assert!(!plan.log.exists());
            assert!(!dir.0.join("ph3-test-0.txt").exists());
        };
        for temporary in [false, true] {
            file("leaf.txt", old);
            for version in [
                "",
                "#ScriptVersion[1]\n",
                "#ScriptVersion[2]\n",
                "#ScriptVersion[3]\n",
            ] {
                let main = format!("{version}{shared}");
                p.drafts[0] = file("main.txt", &main);
                p.texts = temporary.then(|| vec![main]);
                for syntax in [
                    Syntax::Legacy,
                    Syntax::Generations,
                    Syntax::DoWhile,
                    Syntax::DoWhileAndContinue,
                ] {
                    assert!(Stage::prepare_scoped(&p, syntax, None).is_ok());
                }
            }
            // The same bytes are an identifier in the stage and reserved in the player.
            p.game = Some((file("player.txt", &four), file("config.dat", "config")));
            refused(&p, Syntax::DoWhile);
            p.game = None;
            p.drafts[0] = file("main.txt", &four);
            p.texts = temporary.then(|| vec![four.clone()]);
            for syntax in [Syntax::Generations, Syntax::DoWhile] {
                refused(&p, syntax);
            }
            file("leaf.txt", code);
            refused(&p, Syntax::DoWhile);
            assert!(Stage::prepare_scoped(&p, Syntax::DoWhileAndContinue, None).is_ok());
            assert_eq!(fs::read_to_string(dir.0.join("leaf.txt")).unwrap(), code);
        }
        p.drafts.push(file("leaf.txt", "let continued = 1;"));
        p.texts = Some(vec![four, code.into()]);
        refused(&p, Syntax::DoWhile);
        p.texts = None;
        assert!(Stage::prepare_scoped(&p, Syntax::DoWhile, None).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn continue_in_explicit_cp932_is_not_hidden_by_a_utf8_escape() {
        // D2 81 5C is U+0481 and a backslash in UTF-8, but two CP932
        // characters. Only the latter reading ends the string before continue.
        let text = "#ScriptEncoding[CP932]\n#ScriptVersion[4]\nloop(1) { let s = \"\u{481}\\\"; continue; // \"\n}";
        let other = ansi(text.as_bytes()).unwrap();
        assert!(
            !scan(text, &mut 1, Syntax::Generations)
                .unwrap()
                .has_continue
        );
        assert!(
            scan(&other, &mut 1, Syntax::Generations)
                .unwrap()
                .has_continue
        );
        let dir = fixture("continue-cp932", "dummy");
        let mut p = plan(&dir.0);
        let (file, stamp) = &mut p.drafts[0];
        fs::write(&*file, text).unwrap();
        *stamp = storage::stamp(file).unwrap();
        let error = Stage::prepare_scoped(&p, Syntax::DoWhile, None)
            .err()
            .unwrap();
        assert!(error.contains("L-02"), "{error}");
        assert!(!p.log.exists());
        assert_eq!(fs::read(&p.drafts[0].0).unwrap(), text.as_bytes());
    }

    #[test]
    fn continue_uses_parser_tokens_without_adding_hidden_edges() {
        let safe = "Continue CONTINUE _continue continued continue2 あcontinue continue変 ţontinue // continue\n/*continue*/ \"continue\" 'continue'";
        assert!(
            !scan(safe, &mut 1, Syntax::Generations)
                .unwrap()
                .has_continue
        );
        for prefix in ["#Title[\"Test\"] /*", "#Title[\"Test\"] \""] {
            let src = format!("{prefix}\n#include \"./private.txt\"\ncontinue;\n// */ \"");
            let result = scan(&src, &mut 1, Syntax::Generations).unwrap();
            assert!(result.has_continue && result.spans.is_empty());
        }
        for prefix in ["#ScriptVersion[4]", "#include \"continue.txt\""] {
            let src = format!("{prefix} /*\ncontinue;\n*/");
            assert!(
                !scan(&src, &mut 1, Syntax::Generations)
                    .unwrap()
                    .has_continue
            );
        }
        for src in ["continue; do", "do continue;"] {
            let result = scan(src, &mut 1, Syntax::Generations).unwrap();
            assert!(result.has_do && result.has_continue);
        }
    }

    #[test]
    fn verified_generation_checks_every_root_before_writing() {
        let dir = fixture("verified", "dummy");
        let mut p = plan(&dir.0);
        let file = |name: &str, text: &str| {
            let path = dir.0.join(name);
            fs::write(&path, text).unwrap();
            (path.clone(), storage::stamp(&path).unwrap())
        };
        let root = "#include \"./sub.txt\"\n#ScriptVersion[04]";
        p.drafts[0] = file("main.txt", root);
        let sub = file("sub.txt", "#include \"./leaf.txt\"");
        let shared = file("leaf.txt", "// inherited");
        let player = file("player.txt", "#ScriptVersion[2]\n#include \"./sub.txt\"");
        p.game = Some((player, file("config.dat", "config")));
        for temporary in [false, true] {
            p.texts = temporary.then(|| vec![root.into()]);
            assert!(Stage::prepare_for(&p, true).is_ok());
            assert!(Stage::prepare_for(&p, false).is_err());
            file("leaf.txt", "#ScriptVersion[4]");
            assert!(Stage::prepare_for(&p, true)
                .err()
                .unwrap()
                .contains("親の世代 3"));
            assert!(!dir.0.join("ph3-test-0.txt").exists());
            file("leaf.txt", "#ScriptVersion[3]");
            assert!(Stage::prepare_for(&p, true)
                .err()
                .unwrap()
                .contains("親の世代 4"));
            #[cfg(windows)]
            if temporary {
                file("leaf.txt", "// ¥");
                assert!(Stage::prepare_for(&p, true)
                    .err()
                    .unwrap()
                    .contains("文字コード"));
            }
            file("leaf.txt", "// inherited");
        }
        p.drafts.push(sub);
        p.texts = Some(vec![root.into(), "#ScriptEncoding[UTF-8]\n".into()]);
        assert!(Stage::prepare_for(&p, true)
            .err()
            .unwrap()
            .contains("文字コード"));
        assert!(!dir.0.join("ph3-test-0.txt").exists());
        p.texts = Some(vec![root.into(), "#ScriptVersion[4]".into()]);
        assert!(Stage::prepare_for(&p, true).is_err());
        assert_eq!(fs::read_to_string(shared.0).unwrap(), "// inherited");
        assert!(!p.log.exists());
        for extra in ["4", "0", "5", "3", "+4"] {
            let bad = format!("#ScriptVersion[4]\r\n#ScriptVersion[{extra}]");
            assert!(scan(&bad, &mut 4096, Syntax::Generations)
                .unwrap_err()
                .contains("2 行目"));
        }
    }

    #[test]
    fn nested_cycle_duplicate_and_diagnostic() {
        let dir = fixture("stage", "dummy");
        let plan = plan(&dir.0);
        let sub = dir.0.join("子");
        fs::create_dir(&sub).unwrap();
        let child = sub.join("lib.dnh");
        let original = "\u{feff}#include \"../共通.dat\"\r\nfunction 弾() {}";
        fs::write(&child, original).unwrap();
        fs::write(
            dir.0.join("共通.dat"),
            "\u{feff}#include \"./子/lib.dnh\""
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let text = r##"#東方弾幕風[Single]
// #include "missing.txt"
/* #include "./ignored.txt" */
#include "./子/lib.dnh"
# include /* test */ "/共通.dat"
WriteLog("#include");
"##;
        let stage = Stage::build(&plan, &[text.into()]).unwrap();
        assert_eq!(stage.aliases.len(), 3);
        let root = read(&stage.aliases[0].0);
        assert_eq!(root.lines().count(), text.lines().count());
        assert!(root.contains("./子/ph3-test-1.txt"));
        assert!(root.contains("\"ph3-test-2.txt\""));
        assert_eq!(
            read(&stage.aliases[1].0),
            "#include \"../ph3-test-2.txt\"\r\nfunction 弾() {}"
        );
        assert_eq!(
            read(&stage.aliases[2].0),
            "#include \"./子/ph3-test-1.txt\""
        );
        let mut diag =
            linked::Diagnostics::new("run".into(), dir.0.clone(), plan.drafts[0].0.clone());
        diag.aliases = stage.aliases.clone();
        let name = child.to_str().unwrap();
        assert!(diag.read("run", name).is_none());
        diag.update(
            serde_json::json!({"event":"diagnostic","path":stage.aliases[1].0,"line":2})
                .to_string()
                .as_bytes(),
        );
        drop(stage);
        assert!(diag.aliases.iter().all(|(copy, _)| !copy.exists()));
        assert!(diag.read("other", name).is_none());
        assert_eq!(diag.read("run", name).unwrap().2, original.as_bytes());
        assert_eq!(fs::read(&plan.drafts[0].0).unwrap(), b"original");
    }

    #[test]
    fn refuses_escape_invalid_input_and_collisions() {
        let dir = fixture("collision", "dummy");
        let plan = plan(&dir.0);
        for bad in [
            "../out.txt",
            "./missing.txt",
            "//host/dir.txt",
            "th_dnh.exe",
            "./x.txt:stream",
        ] {
            assert!(Stage::build(&plan, &[format!("#include \"{bad}\"")]).is_err());
        }
        let lib = dir.0.join("lib.txt");
        let source = ["#include \"lib.txt\"".into()];
        fs::write(&lib, [255, 254, 0]).unwrap();
        assert!(Stage::build(&plan, &source).is_err());
        fs::write(&lib, "library").unwrap();
        let existing = dir.0.join("ph3-test-1.txt");
        fs::write(&existing, "keep").unwrap();
        assert!(Stage::build(&plan, &source).is_err());
        assert!(!dir.0.join("ph3-test-0.txt").exists());
        assert_eq!(fs::read(existing).unwrap(), b"keep");
        assert_eq!(fs::read(lib).unwrap(), b"library");
    }
    #[test]
    fn open_child_uses_editor_contents_and_rejects_redirects() {
        let dir = fixture("unsaved", "dummy");
        let mut plan = plan(&dir.0);
        let lib = dir.0.join("lib.txt");
        fs::write(&lib, "before").unwrap();
        plan.drafts
            .push((lib.clone(), storage::stamp(&lib).unwrap()));
        let texts = ["#include \".\\lib.txt\"".into(), "編集中の子".into()];
        let stage = Stage::build(&plan, &texts).unwrap();
        assert_eq!(read(&stage.aliases[1].0), "編集中の子");
        assert_eq!(fs::read(&lib).unwrap(), b"before");
        drop(stage);
        assert!(!dir.0.join("ph3-test-1.txt").exists());
        fs::hard_link(&lib, dir.0.join("alias.txt")).unwrap();
        assert!(Stage::build(&plan, &texts).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&plan.drafts[0].0, dir.0.join("link.txt")).unwrap();
            assert!(
                Stage::build(&plan, &["#include \"link.txt\"".into(), "ignored".into()]).is_err()
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn cp932_japanese() {
        assert_eq!(decode(&[0x93, 0x8c, 0x95, 0xfb]).unwrap(), "東方");
        assert!(decode(&[0x81]).is_none());
    }
}
