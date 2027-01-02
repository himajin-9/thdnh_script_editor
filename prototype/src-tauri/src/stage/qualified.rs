//! Require a supporting host for generation-4 qualified names, including
//! the Attack::End constant. Includes can even splice the two colons.
use super::Syntax;

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub(super) struct State(u8);

pub(super) const BOUNDARY: State = State(0);
const WORD: State = State(1);
const RANDOM: State = State(2);
const VELOCITY: State = State(3);
const TRANSFORM: State = State(4);
const CONTROL: State = State(5);
const ATTACK: State = State(6);
const TASK: State = State(7);
const EFFECT: State = State(8);

// Compile shared prefixes once. Index 0 means no transition. Each span still
// maps every possible incoming state to one byte, without expanding includes.
#[derive(Clone, Copy)]
struct Node {
    next: [State; 128],
    scope_gap: bool,
    complete: State,
}

struct Names {
    nodes: [Node; 256],
    len: usize,
}

impl Names {
    const fn edge(&mut self, from: State, byte: u8) -> State {
        let edge = &mut self.nodes[from.0 as usize].next[byte as usize];
        if edge.0 == 0 {
            assert!(self.len < 256);
            *edge = State(self.len as u8);
            self.len += 1;
        }
        *edge
    }

    const fn word(&mut self, mut state: State, bytes: &[u8]) -> State {
        let mut i = 0;
        while i < bytes.len() {
            state = self.edge(state, bytes[i]);
            i += 1;
        }
        state
    }

    const fn add(&mut self, scope: &[u8], member: &[u8], requirement: State) {
        let name = self.word(BOUNDARY, scope);
        // Gaps may surround '::', never separate the colons or split a word.
        let gap = self.edge(name, b' ');
        let colon = self.edge(name, b':');
        self.nodes[gap.0 as usize].scope_gap = true;
        self.nodes[gap.0 as usize].next[b' ' as usize] = gap;
        self.nodes[gap.0 as usize].next[b':' as usize] = colon;
        let start = self.edge(colon, b':');
        self.nodes[start.0 as usize].next[b' ' as usize] = start;
        let end = self.word(start, member);
        assert!(self.nodes[end.0 as usize].complete.0 == 0);
        self.nodes[end.0 as usize].complete = requirement;
    }
}

const fn names() -> Names {
    let mut n = Names {
        nodes: [Node {
            next: [BOUNDARY; 128],
            scope_gap: false,
            complete: BOUNDARY,
        }; 256],
        len: EFFECT.0 as usize + 1,
    };
    n.add(b"Random", b"Real", RANDOM);
    n.add(b"Random", b"Int", RANDOM);
    n.add(b"Move", b"SetVelocity", VELOCITY);
    n.add(b"Render", b"SetTransform", TRANSFORM);
    n.add(b"System", b"GetPlayMode", CONTROL);
    n.add(b"System", b"SetPlayMode", CONTROL);
    n.add(b"Attack", b"EnableEndEvent", ATTACK);
    n.add(b"Attack", b"GetEndReason", ATTACK);
    n.add(b"Attack", b"GetEndDestination", ATTACK);
    n.add(b"Attack", b"IsLastAttack", ATTACK);
    n.add(b"Attack", b"HasNextAttack", ATTACK);
    n.add(b"Attack", b"End", ATTACK);
    n.add(b"Task", b"SetSpawnGroup", TASK);
    n.add(b"Task", b"StopGroup", TASK);
    n.add(b"Task", b"GetGroupCount", TASK);
    n.add(b"Task", b"EnableGroup", TASK);
    n.add(b"Attack", b"WaitForEffect", EFFECT);
    n
}

static NAMES: Names = names();
const STATES: [State; names().len] = {
    let mut states = [BOUNDARY; names().len];
    let mut i = 0;
    while i < states.len() {
        states[i] = State(i as u8);
        i += 1;
    }
    states
};

impl State {
    fn step(self, ch: char, syntax: Syntax) -> Self {
        if self.requirement().is_some() {
            return self;
        }
        let word = ch == '_' || ch.is_alphanumeric();
        let node = &NAMES.nodes[self.0 as usize];
        // The following character must prove the right identifier boundary.
        if !word
            && match node.complete {
                RANDOM => !syntax.random(),
                VELOCITY => !syntax.velocity(),
                TRANSFORM => !syntax.transform(),
                CONTROL | ATTACK => !syntax.attack(),
                TASK => !syntax.task_groups(),
                EFFECT => !syntax.effect_wait(),
                _ => false,
            }
        {
            return node.complete;
        }
        // A word following a space after a scope can start another name.
        if ch.is_ascii() {
            let start = if node.scope_gap && word {
                &NAMES.nodes[0]
            } else {
                node
            };
            let next = start.next[ch as usize];
            if next != BOUNDARY {
                return next;
            }
        }
        if word {
            WORD
        } else {
            BOUNDARY
        }
    }

    pub(super) fn requirement(self) -> Option<&'static str> {
        match self {
            RANDOM => Some("Random::Real・Random::Int には A-01"),
            VELOCITY => Some("Move::SetVelocity には A-02"),
            TRANSFORM => Some("Render::SetTransform には A-03"),
            CONTROL => Some("プレイモードの取得・指定（System::）には B1"),
            ATTACK => Some("攻撃終了の通知・照会（Attack::）には B1"),
            TASK => Some("タスクグループ（Task::）には B2"),
            EFFECT => Some("演出待機（Attack::WaitForEffect）には B3"),
            _ => None,
        }
    }

    pub(super) fn at_eof(self, syntax: Syntax) -> Option<&'static str> {
        self.step(' ', syntax).requirement()
    }
}

// Summarize a run between directives for each possible incoming state.
// Once punctuation resets all unfinished names, only one tail is needed.
// Storage is constant per run, even for large or repeatedly included files.
#[derive(Debug, PartialEq)]
pub(super) struct Span {
    incoming: [State; STATES.len()],
    tail: Option<State>,
    offset: usize,
    syntax: Syntax,
}

impl Span {
    pub(super) fn new(offset: usize, syntax: Syntax) -> Self {
        Self {
            incoming: STATES,
            tail: None,
            offset,
            syntax,
        }
    }

    fn push(&mut self, ch: char) {
        if let Some(state) = &mut self.tail {
            *state = state.step(ch, self.syntax);
        } else {
            for state in &mut self.incoming {
                *state = state.step(ch, self.syntax);
            }
            if !matches!(ch, ' ' | ':') && ch != '_' && !ch.is_alphanumeric() {
                self.tail = Some(BOUNDARY);
            }
        }
    }

    // Comments and skipped headers act as whitespace. A quote is an
    // intervening token, the contents of the literal are never scanned.
    pub(super) fn gap(&mut self, end: usize) {
        if self.offset < end {
            self.push(' ');
        }
    }

    pub(super) fn token(&mut self, at: usize, ch: char) {
        self.gap(at);
        self.push(ch);
        self.offset = at + ch.len_utf8();
    }

    pub(super) fn apply(&self, previous: State) -> State {
        let state = self.incoming[previous.0 as usize];
        if state.requirement().is_some() {
            state
        } else {
            self.tail.unwrap_or(state)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_names_never_hide_a_later_requirement_in_the_same_span() {
        let extensions = [
            (
                include_str!("../../../generation-a01.json"),
                Syntax::Random,
                "A-01",
            ),
            (
                include_str!("../../../generation-a02.json"),
                Syntax::Velocity,
                "A-02",
            ),
            (
                include_str!("../../../generation-a03.json"),
                Syntax::Transform,
                "A-03",
            ),
            (
                include_str!("../../../generation-b1.json"),
                Syntax::Attack,
                "B1",
            ),
            (
                include_str!("../../../generation-b2.json"),
                Syntax::TaskGroups,
                "B2",
            ),
            (
                include_str!("../../../generation-b3.json"),
                Syntax::EffectWait,
                "B3",
            ),
        ];
        let mut previous = Syntax::Constants;
        let mut earlier = String::new();
        for (data, supported, label) in extensions {
            let doc: serde_json::Value = serde_json::from_str(data).unwrap();
            let prefix = earlier.clone();
            for entry in doc["entries"].as_array().unwrap() {
                let name = entry["qualifiedName"].as_str().unwrap();
                let text = format!("{prefix}{name}");
                for (syntax, blocked) in [(previous, true), (supported, false)] {
                    let scanned = super::super::scan(&text, &mut 0, syntax).unwrap();
                    let at_end = scanned.qualified[0][0].apply(BOUNDARY).at_eof(syntax);
                    if blocked {
                        assert!(at_end.is_some_and(|s| s.ends_with(label)), "{name}");
                    } else {
                        assert_eq!(at_end, None, "{name}");
                    }
                }
                earlier.push_str(name);
                earlier.push_str(if entry["kind"] == "constant" {
                    "; "
                } else {
                    "(); "
                });
            }
            previous = supported;
        }
    }

    #[test]
    fn every_split_preserves_the_match_and_both_identifier_boundaries() {
        for (index, state) in STATES.iter().enumerate() {
            assert_eq!(state.0 as usize, index);
        }
        // Use the real scanner. Splitting a comment or a quoted string at a
        // directive is impossible, so only split ordinary name characters.
        let apply = |s: &str, state| {
            let mut budget = 0;
            let scanned =
                super::super::scan(s, &mut budget, super::super::Syntax::Generations).unwrap();
            scanned.qualified[0][0].apply(state)
        };
        for name in [
            "Random::Int",
            "Random::Real",
            "Random \t::\nInt",
            "Move::SetVelocity",
            "Move\t::\nSetVelocity",
            "Render::SetTransform",
            "Render\t::\nSetTransform",
            "System::GetPlayMode",
            "System::SetPlayMode",
            "System \t::\nSetPlayMode",
            "Attack::EnableEndEvent",
            "Attack::GetEndReason",
            "Attack::GetEndDestination",
            "Attack::IsLastAttack",
            "Attack::HasNextAttack",
            "Attack::End",
            "Task::SetSpawnGroup",
            "Task::StopGroup",
            "Task::GetGroupCount",
            "Task::EnableGroup",
            "Task \t::\nStopGroup",
            "Attack::WaitForEffect",
            "Attack\t::\nWaitForEffect",
            "Attack\t::\nEnd",
        ] {
            for i in 0..=name.len() {
                for j in i..=name.len() {
                    let (left, middle, right) = (&name[..i], &name[i..j], &name[j..]);
                    let joined = |before, after| {
                        let state = apply(left, apply(before, BOUNDARY));
                        apply(after, apply(right, apply(middle, state)))
                            .at_eof(Syntax::Generations)
                            .is_some()
                    };
                    assert!(joined("let x = ", "(0,1);"), "{name} {i} {j}");
                    assert!(joined("", ""), "{name} {i} {j}");
                    assert!(!joined("前", "(0,1);"), "{name} {i} {j}");
                    assert!(!joined("_", ""), "{name} {i} {j}");
                    assert!(!joined("", "2"), "{name} {i} {j}");
                    assert!(!joined("", "_後"), "{name} {i} {j}");
                }
            }
        }
    }
}
