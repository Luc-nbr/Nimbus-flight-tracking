//! Several things after each other: the steps of a macro, and the pilot's own
//! small programs. Both become the same list of operations, that runs until a
//! wait and goes on later. No hardware and no simulator here: a [`World`] says
//! what things are and does what must be done.
//!
//! ```text
//! if altitude < 2500 and gear = 0
//!   say "Gear"
//!   wait 0.5
//!   do gear on
//! else
//!   repeat 3
//!     event "HEADING_BUG_INC"
//!   end
//! end
//! set layer = 1 - layer
//! write "L:MY_VAR" = "L:MY_VAR" + 1
//! ```

use std::collections::BTreeSet;

use super::engine::Do;
use super::values::{value, Condition, Source};
use super::{function, Action, Change, CustomKind, FunctionKind, Mode, Step};

pub trait World {
    /// None when it is not known (yet).
    fn get(&mut self, source: &Source) -> Option<f64>;
    fn set(&mut self, name: &str, value: f64);
    fn act(&mut self, action: Action, what: Do);
}

#[derive(Debug, Clone, PartialEq)]
enum Expr {
    Number(f64),
    Read(Source),
    Not(Box<Expr>),
    Minus(Box<Expr>),
    Two(&'static str, Box<Expr>, Box<Expr>),
    Call(&'static str, Vec<Expr>),
}

#[derive(Debug, Clone, PartialEq)]
enum Op {
    /// Seconds.
    Wait(Expr),
    Do(Action, Do),
    /// The same, with a value that is worked out first.
    Give(CustomKind, String, Expr),
    Set(String, Expr),
    Unless(Expr, usize),
    /// Skips what follows when these do not hold.
    When(Vec<Condition>, usize),
    Jump(usize),
    /// Begin counting, or go past the end when it is nothing.
    Repeat(Expr, usize),
    Again(usize),
    Stop,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Program {
    ops: Vec<Op>,
}

/// What is wrong, and in which line (from 1).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Mistake {
    pub line: usize,
    pub text: String,
}

/// More than this without a wait is a program that never ends.
const MOST: usize = 10_000;

pub struct Run {
    program: Program,
    at: usize,
    counts: Vec<u32>,
    /// When it goes on.
    pub wake: u64,
}

impl Run {
    pub fn new(program: Program) -> Self {
        Self { program, at: 0, counts: Vec::new(), wake: 0 }
    }

    /// Go on until the next wait; false when it is done.
    pub fn go(&mut self, now: u64, world: &mut dyn World) -> Result<bool, String> {
        for _ in 0..MOST {
            let Some(op) = self.program.ops.get(self.at) else { return Ok(false) };
            self.at += 1;
            match op {
                Op::Wait(e) => {
                    let s = eval(e, world)?.clamp(0.0, 600.0);
                    if s > 0.0 {
                        self.wake = now + (s * 1000.0) as u64;
                        return Ok(true);
                    }
                }
                Op::Do(a, w) => world.act(a.clone(), w.clone()),
                Op::Give(kind, name, e) => {
                    let value = eval(e, world)?;
                    world.act(Action::Custom { kind: *kind, name: name.clone(), value, add: false }, Do::Tap);
                }
                Op::Set(name, e) => {
                    let v = eval(e, world)?;
                    world.set(name, v);
                }
                Op::Unless(e, to) => {
                    if eval(e, world)? == 0.0 {
                        self.at = *to;
                    }
                }
                Op::When(list, to) => {
                    if !holds(list, world)? {
                        self.at = *to;
                    }
                }
                Op::Jump(to) => self.at = *to,
                Op::Repeat(e, end) => {
                    let n = eval(e, world)?.clamp(0.0, 1000.0) as u32;
                    if n == 0 { self.at = *end } else { self.counts.push(n) }
                }
                Op::Again(start) => {
                    if let Some(n) = self.counts.last_mut() {
                        *n -= 1;
                        if *n > 0 { self.at = *start } else { let _ = self.counts.pop(); }
                    }
                }
                Op::Stop => return Ok(false),
            }
        }
        Err("The script never ends. Put a wait inside the loop.".into())
    }
}

/// How something is called for the pilot.
pub fn label(s: &Source) -> String {
    match s {
        Source::Value { id } => value(id).map(|v| v.name.clone()).unwrap_or_else(|| id.clone()),
        Source::Variable { name, .. } | Source::Dataref { name } | Source::Own { name } => name.clone(),
        Source::Button { .. } => "the button".into(),
    }
}

fn read(s: &Source, world: &mut dyn World) -> Result<f64, String> {
    world.get(s).ok_or_else(|| format!("“{}” is not known in this aircraft.", label(s)))
}

/// Whether all of these hold.
pub fn holds(list: &[Condition], world: &mut dyn World) -> Result<bool, String> {
    for c in list {
        if !c.holds(read(&c.source, world)?) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn eval(e: &Expr, w: &mut dyn World) -> Result<f64, String> {
    let yes = |b: bool| if b { 1.0 } else { 0.0 };
    Ok(match e {
        Expr::Number(n) => *n,
        Expr::Read(s) => read(s, w)?,
        Expr::Not(e) => yes(eval(e, w)? == 0.0),
        Expr::Minus(e) => -eval(e, w)?,
        // The second part is only looked at when it matters.
        Expr::Two("and", a, b) => yes(eval(a, w)? != 0.0 && eval(b, w)? != 0.0),
        Expr::Two("or", a, b) => yes(eval(a, w)? != 0.0 || eval(b, w)? != 0.0),
        Expr::Two(op, a, b) => {
            let (a, b) = (eval(a, w)?, eval(b, w)?);
            let same = (a - b).abs() < 1e-6;
            match *op {
                "+" => a + b,
                "-" => a - b,
                "*" => a * b,
                "/" | "%" if b == 0.0 => return Err("The script divides by zero.".into()),
                "/" => a / b,
                "%" => a.rem_euclid(b),
                "=" => yes(same),
                "!=" => yes(!same),
                "<" => yes(a < b && !same),
                ">" => yes(a > b && !same),
                "<=" => yes(a < b || same),
                _ => yes(a > b || same),
            }
        }
        Expr::Call(f, args) => {
            let mut v = Vec::new();
            for a in args {
                v.push(eval(a, w)?);
            }
            match *f {
                "round" => v[0].round(),
                "abs" => v[0].abs(),
                "min" => v[0].min(v[1]),
                _ => v[0].max(v[1]),
            }
        }
    })
}

/// The number as text in "{altitude}": without a fraction, unless that says something.
pub fn number(v: f64) -> String {
    let v = if v == 0.0 { 0.0 } else { v };
    if v.fract().abs() < 0.005 || v.abs() >= 1000.0 { format!("{v:.0}") } else if v.abs() >= 100.0 { trim(format!("{v:.3}")) } else { trim(format!("{v:.2}")) }
}

/// The same, as it stands in a cockpit: a heading is 87 and not 87.31.
pub fn told(s: &Source, v: f64) -> String {
    let named = match s {
        Source::Value { id } => value(id),
        _ => None,
    };
    let Some(n) = named else { return number(v) };
    match n.unit.as_str() {
        "MHz" => format!("{v:.3}"),
        // A selected speed can be a Mach number, and the pressure can be in inches.
        "kt" | "hPa" if v.abs() < 40.0 && n.group != "Flight" => number(v),
        "°" if n.id == "rudder_trim" => trim(format!("{v:.1}")),
        "kt" | "hPa" | "°" | "°C" | "%" | "kg" | "ft" | "ft/min" => number(v.round()),
        _ if n.id == "squawk" => format!("{v:04.0}"),
        _ => number(v),
    }
}

fn trim(s: String) -> String {
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The parts of a text: as it is, or the name between { and }.
fn pieces(text: &str) -> Vec<Result<&str, Source>> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('{') {
        let Some((name, next)) = after.split_once('}') else { break };
        out.push(Ok(before));
        out.push(Err(source(name.trim())));
        rest = next;
    }
    out.push(Ok(rest));
    out
}

/// "{altitude}" in a text becomes the altitude; what is not known becomes dashes.
pub fn fill(text: &str, world: &mut dyn World) -> String {
    pieces(text)
        .into_iter()
        .map(|p| match p {
            Ok(t) => t.to_string(),
            Err(s) => world.get(&s).map(|v| told(&s, v)).unwrap_or_else(|| "---".into()),
        })
        .collect()
}

pub fn sources_in(text: &str) -> Vec<Source> {
    pieces(text).into_iter().filter_map(Result::err).collect()
}

/// What a name stands for.
pub fn source(name: &str) -> Source {
    let id = name.to_ascii_lowercase().replace('-', "_");
    if value(&id).is_some() {
        Source::Value { id }
    } else if name.contains('/') {
        Source::Dataref { name: name.into() }
    } else if name.contains(':') || name.contains(' ') {
        let (name, unit) = name.split_once(',').unwrap_or((name, ""));
        Source::Variable { name: name.trim().into(), unit: unit.trim().into() }
    } else {
        Source::Own { name: name.to_ascii_lowercase() }
    }
}

impl Program {
    /// The steps of a macro.
    pub fn steps(steps: &[Step]) -> Self {
        let mut ops = Vec::new();
        for s in steps {
            if s.wait > 0 {
                ops.push(Op::Wait(Expr::Number(s.wait as f64 / 1000.0)));
            }
            if !s.when.is_empty() {
                ops.push(Op::When(s.when.clone(), ops.len() + 2));
            }
            ops.push(Op::Do(s.action.clone(), press(&s.action)));
        }
        Self { ops }
    }

    /// Everything it looks at.
    pub fn sources(&self) -> Vec<Source> {
        fn of(e: &Expr, out: &mut Vec<Source>) {
            match e {
                Expr::Number(_) => {}
                Expr::Read(s) => out.push(s.clone()),
                Expr::Not(e) | Expr::Minus(e) => of(e, out),
                Expr::Two(_, a, b) => [a, b].into_iter().for_each(|e| of(e, out)),
                Expr::Call(_, a) => a.iter().for_each(|e| of(e, out)),
            }
        }
        let mut out = Vec::new();
        for op in &self.ops {
            match op {
                Op::Wait(e) | Op::Give(_, _, e) | Op::Set(_, e) | Op::Unless(e, _) | Op::Repeat(e, _) => of(e, &mut out),
                Op::When(list, _) => out.extend(list.iter().map(|c| c.source.clone())),
                Op::Do(a, _) => out.extend(sources_of(a)),
                _ => {}
            }
        }
        out
    }

    /// Names of its own that it changes, and those that it looks at.
    pub fn own(&self) -> (BTreeSet<String>, BTreeSet<String>) {
        let sets = self.ops.iter().filter_map(|o| if let Op::Set(n, _) = o { Some(n.clone()) } else { None }).collect();
        let gets = self.sources().into_iter().filter_map(|s| if let Source::Own { name } = s { Some(name) } else { None }).collect();
        (sets, gets)
    }
}

/// What an action has to know before it can be done.
pub fn sources_of(a: &Action) -> Vec<Source> {
    match a {
        Action::Say { text } => sources_in(text),
        Action::Custom { kind: CustomKind::Variable, name, add: true, .. } => vec![Source::Variable { name: name.trim().into(), unit: String::new() }],
        Action::Custom { kind: CustomKind::Dataref, name, add: true, .. } => vec![Source::Dataref { name: name.trim().into() }],
        Action::Steps { steps } => Program::steps(steps).sources(),
        Action::Script { text } => compile(text).map(|p| p.sources()).unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// What a single press means for this action.
pub fn press(a: &Action) -> Do {
    match a {
        Action::Function { mode: Mode::On | Mode::Follow, .. } => Do::On,
        Action::Function { mode: Mode::Off, .. } => Do::Off,
        _ => Do::Tap,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Word(String),
    Text(String),
    Number(f64),
    Sign(&'static str),
}

const SIGNS: [&str; 16] = ["<=", ">=", "!=", "==", "<>", "+", "-", "*", "/", "%", "(", ")", "<", ">", "=", ","];

fn tokens(line: &str) -> Result<Vec<Token>, String> {
    let mut out = Vec::new();
    let mut rest = line.trim_start();
    while let Some(c) = rest.chars().next() {
        if c == '#' {
            break;
        }
        let used = if c == '"' {
            let end = rest[1..].find('"').ok_or("A text needs a \" at its end.")?;
            out.push(Token::Text(rest[1..1 + end].to_string()));
            end + 2
        } else if c.is_ascii_digit() || (c == '.' && rest[1..].starts_with(|c: char| c.is_ascii_digit())) {
            let end = rest.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(rest.len());
            out.push(Token::Number(rest[..end].parse().map_err(|_| format!("“{}” is not a number.", &rest[..end]))?));
            end
        } else if c.is_alphabetic() || c == '_' {
            let end = rest.find(|c: char| !c.is_alphanumeric() && c != '_').unwrap_or(rest.len());
            out.push(Token::Word(rest[..end].to_ascii_lowercase()));
            end
        } else {
            let sign = SIGNS.into_iter().find(|s| rest.starts_with(s)).ok_or_else(|| format!("“{c}” means nothing here."))?;
            out.push(Token::Sign(match sign { "==" => "=", "<>" => "!=", s => s }));
            sign.len()
        };
        rest = rest[used..].trim_start();
    }
    Ok(out)
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn sign(&mut self, any: &[&'static str]) -> Option<&'static str> {
        let found = match self.peek() {
            Some(Token::Sign(s)) => any.iter().find(|a| *a == s).copied(),
            Some(Token::Word(w)) => any.iter().find(|a| *a == w).copied(),
            _ => None,
        };
        self.at += found.is_some() as usize;
        found
    }

    fn need(&mut self, s: &'static str) -> Result<(), String> {
        self.sign(&[s]).map(|_| ()).ok_or_else(|| format!("“{s}” is missing."))
    }

    fn text(&mut self, what: &str) -> Result<String, String> {
        match self.peek().cloned() {
            Some(Token::Text(t)) if !t.trim().is_empty() => {
                self.at += 1;
                Ok(t)
            }
            _ => Err(format!("Put {what} between \"quotes\".")),
        }
    }

    fn end(&self) -> Result<(), String> {
        match self.peek() {
            None => Ok(()),
            Some(Token::Word(w) | Token::Text(w)) => Err(format!("“{w}” does not belong here.")),
            Some(Token::Number(n)) => Err(format!("“{n}” does not belong here.")),
            Some(Token::Sign(s)) => Err(format!("“{s}” does not belong here.")),
        }
    }

    fn expr(&mut self) -> Result<Expr, String> {
        self.level(0)
    }

    fn level(&mut self, n: usize) -> Result<Expr, String> {
        const LEVELS: [&[&str]; 5] = [&["or"], &["and"], &["<=", ">=", "!=", "<", ">", "="], &["+", "-"], &["*", "/", "%"]];
        self.depth += 1;
        if self.depth > 200 {
            return Err("This is too long for one line.".into());
        }
        let out = if n == 1 && self.sign(&["not"]).is_some() {
            Expr::Not(Box::new(self.level(2)?))
        } else if n == LEVELS.len() {
            self.one()?
        } else {
            let mut a = self.level(n + 1)?;
            while let Some(op) = self.sign(LEVELS[n]) {
                let b = if n == 1 && self.sign(&["not"]).is_some() { Expr::Not(Box::new(self.level(2)?)) } else { self.level(n + 1)? };
                a = Expr::Two(op, Box::new(a), Box::new(b));
            }
            a
        };
        self.depth -= 1;
        Ok(out)
    }

    fn one(&mut self) -> Result<Expr, String> {
        if self.sign(&["-"]).is_some() {
            return Ok(Expr::Minus(Box::new(self.level(5)?)));
        }
        if self.sign(&["("]).is_some() {
            let e = self.expr()?;
            self.need(")")?;
            return Ok(e);
        }
        let token = self.peek().cloned().ok_or("Something is missing at the end of this line.")?;
        self.at += 1;
        Ok(match token {
            Token::Number(n) => Expr::Number(n),
            Token::Text(t) => Expr::Read(source(t.trim())),
            Token::Sign(s) => return Err(format!("“{s}” does not belong here.")),
            Token::Word(w) => {
                if let Some(v) = match w.as_str() { "on" | "yes" | "true" => Some(1.0), "off" | "no" | "false" => Some(0.0), _ => None } {
                    return Ok(Expr::Number(v));
                }
                if let Some((f, n)) = [("round", 1), ("abs", 1), ("min", 2), ("max", 2)].into_iter().find(|f| f.0 == w) {
                    self.need("(")?;
                    let mut args = vec![self.expr()?];
                    while args.len() < n {
                        self.need(",")?;
                        args.push(self.expr()?);
                    }
                    self.need(")")?;
                    return Ok(Expr::Call(f, args));
                }
                if RESERVED.contains(&w.as_str()) {
                    return Err(format!("“{w}” does not belong here."));
                }
                Expr::Read(source(&w))
            }
        })
    }
}

const RESERVED: [&str; 18] = ["if", "else", "end", "repeat", "do", "event", "input", "command", "write", "press", "say", "play", "wait", "set", "stop", "and", "or", "not"];

/// From the text of the pilot; or where it goes wrong.
pub fn compile(text: &str) -> Result<Program, Mistake> {
    enum Open {
        If { fix: usize, line: usize },
        Else { fix: usize, line: usize },
        Repeat { fix: usize, line: usize },
    }
    let mut ops: Vec<Op> = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let wrong = |text: String| Mistake { line: i + 1, text };
        let tokens = tokens(line).map_err(wrong)?;
        let mut p = Parser { tokens, at: 1, depth: 0 };
        let word = match p.tokens.first() {
            None => continue,
            Some(Token::Word(w)) => w.clone(),
            Some(_) => return Err(wrong("A line starts with a word, like “do” or “if”.".into())),
        };
        let mut one = || -> Result<(), String> {
            match word.as_str() {
                "if" => {
                    ops.push(Op::Unless(p.expr()?, 0));
                    p.sign(&["then"]);
                    open.push(Open::If { fix: ops.len() - 1, line: i + 1 });
                }
                "else" => {
                    let Some(Open::If { fix, line }) = open.pop() else { return Err("This “else” has no “if”.".into()) };
                    ops.push(Op::Jump(0));
                    open.push(Open::Else { fix: ops.len() - 1, line });
                    let here = ops.len();
                    if let Op::Unless(_, to) = &mut ops[fix] {
                        *to = here;
                    }
                }
                "repeat" => {
                    ops.push(Op::Repeat(p.expr()?, 0));
                    open.push(Open::Repeat { fix: ops.len() - 1, line: i + 1 });
                }
                "end" => {
                    p.sign(&["if", "repeat"]);
                    let fix = match open.pop().ok_or("This “end” closes nothing.")? {
                        Open::Repeat { fix, .. } => {
                            ops.push(Op::Again(fix + 1));
                            fix
                        }
                        Open::If { fix, .. } | Open::Else { fix, .. } => fix,
                    };
                    let here = ops.len();
                    if let Op::Unless(_, to) | Op::Repeat(_, to) | Op::Jump(to) = &mut ops[fix] {
                        *to = here;
                    }
                }
                "wait" => {
                    ops.push(Op::Wait(p.expr()?));
                    p.sign(&["s", "sec", "seconds", "second"]);
                }
                "stop" => ops.push(Op::Stop),
                "set" => {
                    let Some(Token::Word(name)) = p.peek().cloned() else { return Err("“set” needs a name.".into()) };
                    if value(&name).is_some() {
                        return Err(format!("“{name}” belongs to the simulator. Use “do” to change it, or choose another name."));
                    }
                    if RESERVED.contains(&name.as_str()) {
                        return Err(format!("“{name}” cannot be a name."));
                    }
                    p.at += 1;
                    p.need("=")?;
                    ops.push(Op::Set(name, p.expr()?));
                }
                "write" => {
                    let name = p.text("the variable")?;
                    p.need("=")?;
                    let kind = if name.contains('/') { CustomKind::Dataref } else { CustomKind::Variable };
                    ops.push(Op::Give(kind, name, p.expr()?));
                }
                "event" | "input" => {
                    let name = p.text("the name")?;
                    p.sign(&["="]);
                    let e = if p.peek().is_some() { p.expr()? } else { Expr::Number(0.0) };
                    ops.push(Op::Give(if word == "event" { CustomKind::Event } else { CustomKind::Input }, name, e));
                }
                "command" => ops.push(Op::Do(Action::Custom { kind: CustomKind::Command, name: p.text("the command")?, value: 0.0, add: false }, Do::Tap)),
                "press" => {
                    let keys = p.text("the key")?;
                    super::keys::Combo::parse(&keys).ok_or_else(|| format!("There is no key “{keys}”. Write it like \"Ctrl+KeyG\"."))?;
                    ops.push(Op::Do(Action::Keys { keys }, Do::Tap));
                }
                "say" => ops.push(Op::Do(Action::Say { text: p.text("what to say")? }, Do::Tap)),
                "play" => ops.push(Op::Do(Action::Sound { file: p.text("the file")? }, Do::Tap)),
                "do" => {
                    let mut words: Vec<String> = Vec::new();
                    while let Some(t) = p.peek().cloned() {
                        match t {
                            Token::Word(w) => words.push(w),
                            Token::Number(n) => words.push(n.to_string()),
                            Token::Sign("-") => {}
                            _ => break,
                        }
                        p.at += 1;
                    }
                    let mode = match words.last().map(String::as_str) {
                        Some("on") => Mode::On,
                        Some("off") => Mode::Off,
                        _ => Mode::Toggle,
                    };
                    let whole = words.join("-").replace('_', "-");
                    // "gear-up" can be a name by itself, so the whole is tried first.
                    let (id, mode) = if function(&whole).is_some() { (whole, Mode::Toggle) } else if mode != Mode::Toggle { (words[..words.len() - 1].join("-").replace('_', "-"), mode) } else { (whole, mode) };
                    let f = function(&id).ok_or_else(|| format!("There is no function “{id}”."))?;
                    if f.kind == FunctionKind::Axis {
                        return Err(format!("“{}” needs a lever.", f.name));
                    }
                    let a = Action::Function { id, mode };
                    let what = press(&a);
                    ops.push(Op::Do(a, what));
                }
                w => return Err(format!("“{w}” is not something a script can do.")),
            }
            p.end()
        };
        one().map_err(wrong)?;
    }
    if let Some(Open::If { line, .. } | Open::Else { line, .. } | Open::Repeat { line, .. }) = open.pop() {
        return Err(Mistake { line, text: "This has no “end”.".into() });
    }
    Ok(Program { ops })
}

/// What an own variable becomes.
pub fn change(now: f64, change: Change, value: f64) -> f64 {
    match change {
        Change::Set => value,
        Change::Add => now + value,
        Change::Flip => if now == 0.0 { 1.0 } else { 0.0 },
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::does;
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Pretend {
        known: HashMap<Source, f64>,
        did: Vec<String>,
    }

    impl World for Pretend {
        fn get(&mut self, s: &Source) -> Option<f64> {
            self.known.get(s).copied().or(matches!(s, Source::Own { .. }).then_some(0.0))
        }
        fn set(&mut self, name: &str, v: f64) {
            self.known.insert(Source::Own { name: name.into() }, v);
        }
        fn act(&mut self, a: Action, what: Do) {
            let did = match a {
                Action::Function { id, .. } => format!("{id} {what:?}"),
                Action::Custom { name, value, .. } => format!("{name}={value}"),
                Action::Say { text } => format!("say {}", fill(&text, self)),
                a => format!("{a:?}"),
            };
            self.did.push(did);
        }
    }

    fn know(list: &[(&str, f64)]) -> Pretend {
        Pretend { known: list.iter().map(|(n, v)| (source(n), *v)).collect(), did: vec![] }
    }

    /// Everything it does, with the time of every wait.
    fn run(text: &str, world: &mut Pretend) -> Vec<String> {
        let mut r = Run::new(compile(text).unwrap());
        let mut now = 0;
        while r.go(now, world).unwrap() {
            world.did.push(format!("@{}", r.wake));
            now = r.wake;
        }
        std::mem::take(&mut world.did)
    }

    #[test]
    fn choosing_and_waiting() {
        let text = "# comes in low\nif altitude < 2500 and not gear = on\n  say \"{altitude} feet, gear\"\n  wait 0.5\n  do gear on\nelse\n  do landing lights off\nend\ndo gear";
        assert_eq!(run(text, &mut know(&[("altitude", 1800.4), ("gear", 0.0)])), ["say 1800 feet, gear", "@500", "gear On", "gear Tap"]);
        assert_eq!(run(text, &mut know(&[("altitude", 9000.0), ("gear", 0.0)])), ["landing-lights Off", "gear Tap"]);
    }

    #[test]
    fn counting_and_working_out() {
        let text = "set n = 2\nrepeat n + 1\n  repeat 2\n    set total = total + n * 2 - 1\n  end\nend\nwrite \"L:X\" = round(total / 4) % 4\nevent \"E\" max(1, -3)";
        assert_eq!(run(text, &mut know(&[])), ["L:X=1", "E=1"]);
        assert_eq!(run("repeat 0\ndo gear\nend\nif 1 = 2 or 3 > 2\nstop\nend\ndo gear", &mut know(&[])), Vec::<String>::new());
    }

    #[test]
    fn mistakes_have_a_line() {
        let wrong = |t: &str| compile(t).unwrap_err();
        assert_eq!(wrong("do gear\nfly home").line, 2);
        assert_eq!(wrong("if gear\ndo gear").line, 1);
        assert!(wrong("end").text.contains("closes nothing"));
        assert!(wrong("do throttle").text.contains("lever"));
        assert!(wrong("do something odd").text.contains("something-odd"));
        assert!(wrong("set gear = 1").text.contains("belongs"));
        assert!(wrong("say hello").text.contains("quotes"));
        assert!(wrong("wait 1 2").text.contains("does not belong"));
        assert!(wrong("set x = 1 +").text.contains("missing"));
        assert!(wrong(&format!("set x = {}1", "(".repeat(5000))).text.contains("too long"));
        assert!(wrong("press \"Banana\"").text.contains("Banana"));
    }

    #[test]
    fn a_loop_without_an_end_is_stopped() {
        let text = "repeat 1000\nrepeat 1000\nset x = x + 1\nend\nend";
        assert!(Run::new(compile(text).unwrap()).go(0, &mut know(&[])).unwrap_err().contains("never ends"));
        assert!(Run::new(compile("set x = 1 / y").unwrap()).go(0, &mut know(&[])).is_err());
        let unknown = Run::new(compile("if altitude > 3\nend").unwrap()).go(0, &mut know(&[]));
        assert_eq!(unknown.unwrap_err(), "“Altitude” is not known in this aircraft.");
    }

    #[test]
    fn steps_of_a_macro() {
        let when = vec![Condition { source: source("gear"), is: Default::default(), value: 1.0 }];
        let steps = [Step { wait: 0, when, action: does("beacon") }, Step { wait: 250, when: vec![], action: does("gear") }];
        for (gear, want) in [(1.0, vec!["beacon Tap", "gear Tap"]), (0.0, vec!["gear Tap"])] {
            let mut w = know(&[("gear", gear)]);
            let mut r = Run::new(Program::steps(&steps));
            assert!(r.go(100, &mut w).unwrap());
            assert_eq!(r.wake, 350);
            assert!(!r.go(350, &mut w).unwrap());
            assert_eq!(w.did, want);
        }
    }

    #[test]
    fn what_it_looks_at() {
        let p = compile("if \"L:A\" > 1\nsay \"{heading} {count}\"\nend\nset b = c").unwrap();
        assert_eq!(p.sources(), [source("L:A"), source("heading"), source("count"), source("c")]);
        let (sets, gets) = p.own();
        assert_eq!((sets.len(), gets.len()), (1, 2));
        assert_eq!(source("sim/x/y"), Source::Dataref { name: "sim/x/y".into() });
        assert_eq!(source("PLANE ALTITUDE, feet"), Source::Variable { name: "PLANE ALTITUDE".into(), unit: "feet".into() });
    }

    #[test]
    fn numbers_as_text() {
        assert_eq!(["118.705", "29.92", "0.78", "250", "-0"].map(|n| number(n.parse().unwrap())), ["118.705", "29.92", "0.78", "250", "0"]);
        let shown = |id: &str, v| told(&Source::Value { id: id.into() }, v);
        assert_eq!([shown("heading", 304.05), shown("com1", 122.8), shown("ap_speed", 0.78), shown("airspeed", 308.9), shown("mach", 0.693), shown("squawk", 21.0), shown("baro", 29.92)], ["304", "122.800", "0.78", "309", "0.69", "0021", "29.92"]);
        assert_eq!(fill("no {braces", &mut know(&[])), "no {braces");
        assert_eq!(fill("{altitude} ft", &mut know(&[])), "--- ft");
    }
}
