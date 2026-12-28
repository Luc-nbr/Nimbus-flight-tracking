//! How WinWing's panels want their lights and displays: only numbers in, and
//! the messages out. The sequence number is filled in when a message is sent.

pub type Packet = Vec<u8>;

/// What a window of digits shows.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Window {
    #[default]
    Blank,
    Dashes,
    Number(f64),
}

/// Which parts of a digit are lit, a to g from bit 0.
fn segments(c: char) -> u8 {
    match c {
        '0' => 0x3F,
        '1' => 0x06,
        '2' => 0x5B,
        '3' => 0x4F,
        '4' => 0x66,
        '5' | 'S' => 0x6D,
        '6' => 0x7D,
        '7' => 0x07,
        '8' => 0x7F,
        '9' => 0x6F,
        '-' => 0x40,
        't' => 0x78,
        'd' => 0x5E,
        'L' => 0x38,
        // There is no real R in seven segments.
        'R' => 0x77,
        _ => 0,
    }
}

/// The same with a bit of its own for every segment.
fn with(c: char, bits: [u8; 7]) -> u8 {
    let s = segments(c);
    bits.iter().enumerate().filter(|(i, _)| s >> i & 1 == 1).fold(0, |all, (_, b)| all | b)
}

/// Exactly `n` characters; with zeros in front, as the real windows have.
fn digits(w: Window, n: usize) -> Vec<char> {
    let text = match w {
        Window::Blank => " ".repeat(n),
        Window::Dashes => "-".repeat(n),
        Window::Number(v) => {
            let text = format!("{:0n$.0}", v.abs());
            if text.len() > n { "-".repeat(n) } else { text }
        }
    };
    text.chars().collect()
}

pub fn light(id: [u8; 2], led: u8, value: u8) -> Packet {
    vec![0x02, id[0], id[1], 0, 0, 0x03, 0x49, led, value, 0, 0, 0, 0, 0]
}

/// A message for a display: `len` counts from the fifth byte.
fn report(len: u8, body: &[u8]) -> Packet {
    let mut out = vec![0u8; 64];
    out[0] = 0xF0;
    out[3] = len;
    out[4..4 + body.len()].copy_from_slice(body);
    out
}

/// `text` as bytes, at `at`.
fn put(mut packet: Packet, at: usize, bytes: &[u8]) -> Packet {
    packet[at..at + bytes.len()].copy_from_slice(bytes);
    packet
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Fcu {
    pub speed: Window,
    pub heading: Window,
    pub altitude: Window,
    pub vs: Window,
    pub mach: bool,
    /// Track and path angle, in place of heading and vertical speed.
    pub track: bool,
    pub managed: [bool; 3],
    /// The labels on the glass.
    pub labels: bool,
}

pub fn fcu(f: &Fcu) -> Vec<Packet> {
    const FONT: [u8; 7] = [0x80, 0x40, 0x20, 0x10, 0x02, 0x08, 0x04];
    let mut b = [0u8; 42];
    let speed = match f.speed {
        Window::Number(v) if f.mach => Window::Number(v * if v < 10.0 { 100.0 } else { 1.0 }),
        w => w,
    };
    for (i, c) in digits(speed, 3).into_iter().enumerate() {
        b[25 + i] = with(c, FONT);
    }
    // In the other windows a digit is spread over two bytes.
    let mut wide = |last: usize, text: Vec<char>| {
        let n = text.len();
        for (i, c) in text.into_iter().enumerate() {
            let v = with(c, FONT);
            let at = last + 1 + i - n;
            b[at] |= v >> 4;
            b[at - 1] |= (v & 0x0E) << 4;
        }
    };
    wide(31, digits(f.heading, 3));
    wide(37, digits(f.altitude, 5));
    let vs = match f.vs {
        // One degree and a tenth, in the first two places.
        Window::Number(v) if f.track => digits(Window::Number(v * 10.0), 2).into_iter().chain([' ', ' ']).collect(),
        w => digits(w, 4),
    };
    wide(41, vs);
    let mut flag = |on: bool, at: usize, bit: u8| {
        if on {
            b[at] |= bit;
        }
    };
    let on = f.labels;
    flag(on && !f.mach, 28, 0x08);
    flag(on && f.mach, 28, 0x04);
    flag(f.managed[0], 28, 0x02);
    flag(f.mach && matches!(f.speed, Window::Number(_)), 26, 0x01);
    flag(on && !f.track, 31, 0x80);
    flag(on && f.track, 31, 0x40);
    flag(on, 31, 0x20);
    flag(f.managed[1], 31, 0x10);
    for (track, bits) in [(false, 0x0C), (true, 0x03)] {
        flag(on && f.track == track, 32, bits);
    }
    flag(on, 33, 0x10);
    for at in [34, 35, 36] {
        flag(on, at, 0x10);
    }
    flag(f.managed[2], 40, 0x10);
    flag(on && !f.track, 41, 0x40);
    flag(on && f.track, 41, 0x80);
    if let Window::Number(v) = f.vs {
        flag(true, 37, 0x10);
        flag(v >= 0.0, 39, 0x10);
        flag(f.track, 38, 0x10);
    }
    let head = [0x10, 0xBB, 0, 0, 2, 1, 0, 0, 0xFF, 0xFF, 2, 0, 0, 0x20];
    let commit = [0x10, 0xBB, 0, 0, 3, 1, 0, 0, 0xFF, 0xFF, 2];
    vec![put(report(0x31, &head), 25, &b[25..]), report(0x11, &commit)]
}

/// To be sent once before anything is shown.
pub fn fcu_start() -> Vec<Packet> {
    let mut p = vec![0u8; 64];
    (p[0], p[1]) = (0xF0, 0x02);
    vec![p]
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Baro {
    #[default]
    Blank,
    Standard,
    Hpa(f64),
    Inches(f64),
}

/// `id`: 0x0D for the left panel, 0x0E for the right one.
pub fn baro(id: u8, baro: Baro) -> Vec<Packet> {
    const FONT: [u8; 7] = [0x10, 0x20, 0x40, 0x08, 0x04, 0x01, 0x02];
    let (text, point, mode): (Vec<char>, bool, u8) = match baro {
        Baro::Blank => (vec![' '; 4], false, 0),
        Baro::Standard => ("Std ".chars().collect(), false, 0),
        Baro::Hpa(v) => (digits(Window::Number(v.round()), 4), false, 2),
        Baro::Inches(v) => (digits(Window::Number((v * 100.0).round()), 4), true, 2),
    };
    let mut five = [0u8; 5];
    for (b, c) in five.iter_mut().zip(text) {
        *b = with(c, FONT);
    }
    if point {
        five[1] |= 0x80;
    }
    five[4] = mode;
    let head = [id, 0xBF, 0, 0, 2, 1, 0, 0, 0xFF, 0xFF, 0x1D, 0, 0, 0x09];
    vec![put(report(0x1A, &head), 25, &five), report(0x11, &[id, 0xBF, 0, 0, 3, 1, 0, 0, 0x4C, 0x0C, 0x1D])]
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Pap3 {
    pub course: [Window; 2],
    pub speed: Window,
    pub heading: Window,
    pub altitude: Window,
    pub vs: Window,
    pub mach: bool,
    pub labels: bool,
}

pub fn pap3(p: &Pap3) -> Vec<Packet> {
    // The byte of every segment, a to g, for each of the four groups of digits.
    const LEFT: [usize; 7] = [0x35, 0x31, 0x2D, 0x29, 0x25, 0x21, 0x1D];
    const HIGH: [usize; 7] = [0x36, 0x32, 0x2E, 0x2A, 0x26, 0x22, 0x1E];
    const LOW: [usize; 7] = [0x37, 0x33, 0x2F, 0x2B, 0x27, 0x23, 0x1F];
    const RIGHT: [usize; 7] = [0x38, 0x34, 0x30, 0x2C, 0x28, 0x24, 0x20];
    let mut b = [0u8; 64];
    let mut show = |text: Vec<char>, places: &[([usize; 7], u8)]| {
        for (c, (bytes, mask)) in text.into_iter().zip(places) {
            for (i, at) in bytes.iter().enumerate() {
                if segments(c) >> i & 1 == 1 {
                    b[*at] |= mask;
                }
            }
        }
    };
    show(digits(p.course[0], 3), &[(LEFT, 0x80), (LEFT, 0x40), (LEFT, 0x20)]);
    show(digits(p.course[1], 3), &[(RIGHT, 0x40), (RIGHT, 0x20), (RIGHT, 0x10)]);
    let mach = p.mach && matches!(p.speed, Window::Number(_));
    let speed = match p.speed {
        // ".78", as on the real one.
        Window::Number(v) if mach => " ".chars().chain(digits(Window::Number(v * if v < 10.0 { 100.0 } else { 1.0 }), 2)).collect::<Vec<_>>(),
        w => digits(w, 3),
    };
    show(std::iter::once(' ').chain(speed).collect(), &[(LEFT, 0x08), (LEFT, 0x04), (LEFT, 0x02), (LEFT, 0x01)]);
    show(digits(p.heading, 3), &[(HIGH, 0x40), (HIGH, 0x20), (HIGH, 0x10)]);
    // Without a zero in front, except the one of nothing.
    let mut altitude = digits(p.altitude, 5);
    for i in 0..4 {
        if altitude[i] != '0' {
            break;
        }
        altitude[i] = ' ';
    }
    show(altitude, &[(HIGH, 0x04), (HIGH, 0x02), (HIGH, 0x01), (LOW, 0x80), (LOW, 0x40)]);
    show(digits(p.vs, 4), &[(LOW, 0x08), (LOW, 0x04), (LOW, 0x02), (LOW, 0x01)]);
    let mut flag = |on: bool, at: usize, bit: u8| {
        if on {
            b[at] |= bit;
        }
    };
    flag(mach, 0x19, 0x04);
    if let Window::Number(v) = p.vs {
        flag(v.round() != 0.0, 0x1F, 0x10);
        flag(v.round() > 0.0, 0x2C, 0x80);
        flag(v.round() > 0.0, 0x28, 0x80);
    }
    if p.labels {
        flag(!p.mach, 0x36, 0x80);
        flag(p.mach, 0x32, 0x80);
        flag(p.mach, 0x2E, 0x80);
        flag(true, 0x36, 0x08);
        flag(true, 0x32, 0x08);
        flag(true, 0x38, 0x80);
    }
    let head = [0x0F, 0xBF, 0, 0, 2, 1, 0, 0, 0xDF, 0xA2, 0x50, 0, 0, 0xB0];
    let commit = put(put(report(0x2A, &[]), 0x1D, &[0x0F, 0xBF, 0, 0, 3, 1]), 0x25, &[0xDF, 0xA2, 0x50]);
    vec![put(report(0x38, &head), 25, &b[25..57]), report(0x38, &[]), report(0x38, &[]), commit]
}

pub fn pap3_start() -> Vec<Packet> {
    vec![report(0x12, &[0x0F, 0xBF, 0, 0, 4, 1, 0, 0, 0x26, 0xCC, 0, 0, 0, 1, 0, 0, 0, 3])]
}

/// The small display of the throttle: a letter and a number, like "L 1.2".
pub fn trim(value: Window) -> Vec<Packet> {
    const ROWS: [usize; 7] = [53, 49, 45, 41, 37, 33, 29];
    let mut p = report(0x35, &[0x01, 0xB9, 0, 0, 2, 1, 0, 0, 0xFF, 0xFF, 0, 0, 0, 0x24]);
    let text: Vec<char> = match value {
        Window::Number(v) => {
            let tenths = (v.abs() * 10.0).round();
            let side = if tenths == 0.0 { ' ' } else if v < 0.0 { 'L' } else { 'R' };
            let number = digits(Window::Number(tenths), 3);
            // The point is after the third place.
            p[25] = 1 << 2;
            [side, if number[0] == '0' { ' ' } else { number[0] }, number[1], number[2]].into()
        }
        w => digits(w, 4),
    };
    for (place, c) in text.into_iter().enumerate() {
        for (i, at) in ROWS.iter().enumerate() {
            p[*at] |= (segments(c) >> i & 1) << place;
        }
    }
    vec![p, report(0x11, &[0x01, 0xB9, 0, 0, 3, 1, 0, 0, 0xFF, 0xFF])]
}

pub const COLUMNS: usize = 24;
pub const ROWS: usize = 14;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Color {
    Amber = 1,
    White,
    Cyan,
    Green,
    Magenta,
    Red,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cell {
    pub char: char,
    pub color: Color,
    pub small: bool,
}

pub const EMPTY: Cell = Cell { char: ' ', color: Color::White, small: false };

/// Whole text of a CDU, row after row.
pub fn cdu(cells: &[Cell]) -> Vec<Packet> {
    let mut bytes = Vec::with_capacity(1100);
    for i in 0..COLUMNS * ROWS {
        let c = cells.get(i).copied().unwrap_or(EMPTY);
        let attribute = 33 * c.color as u16 + if c.small { 363 } else { 0 };
        bytes.extend(attribute.to_le_bytes());
        // The panel knows capitals, digits, signs and a few symbols; the rest would be a gap.
        let char = match c.char {
            '°' | '☐' | '←' | '→' | '↑' | '↓' => c.char,
            c if c.is_ascii_graphic() => c,
            _ => ' ',
        };
        bytes.extend(char.to_string().bytes());
    }
    bytes
        .chunks(63)
        .map(|part| {
            let mut p = vec![0u8; 64];
            p[0] = 0xF2;
            p[1..1 + part.len()].copy_from_slice(part);
            p
        })
        .collect()
}

/// Gives the screen of a CDU its size and its colours.
pub fn cdu_start(id: u8) -> Vec<Packet> {
    const FIRST: [u8; 3] = [0xC4, 0x24, 0x0A];
    const NEXT: [u8; 3] = [0x76, 0x72, 0x19];
    // Blue, green, red and how solid, in the order that the text counts its colours.
    const COLORS: [[u8; 4]; 11] = [
        [0, 0, 0, 0xFF],
        [0, 0xA5, 0xFF, 0xFF],
        [0xFF, 0xFF, 0xFF, 0xFF],
        [0xFF, 0xFF, 0, 0xFF],
        [0x3D, 0xFF, 0, 0xFF],
        [0xFF, 0x63, 0xFF, 0xFF],
        [0, 0, 0xFF, 0xFF],
        [0, 0xFF, 0xFF, 0xFF],
        [0x42, 0x5C, 0x61, 0xFF],
        [0x77, 0x77, 0x77, 0xFF],
        [0x5E, 0x73, 0x79, 0xFF],
    ];
    let mut stream: Vec<u8> = Vec::new();
    let mut block = |what: u8, time: [u8; 3], data: &[u8]| {
        stream.extend([id, 0xBB, 0, 0, what, 1, 0, 0]);
        stream.extend(time);
        stream.extend([0, 0]);
        stream.extend((data.len() as u32).to_le_bytes());
        stream.extend(data);
    };
    block(0x1E, FIRST, &[]);
    // Where the text begins, and the size of a character.
    block(0x18, FIRST, &[0x34, 0, 0x18, 0, 0x0E, 0, 0x18, 0]);
    let mut item = |time, kind: u8, value: [u8; 4], number: u8| {
        let [a, b, c, d] = value;
        block(0x19, time, &[kind, 0, a, b, c, d, number, 0, 0, 0, 0, 0, 0, 0]);
    };
    item(FIRST, 1, [5, 0, 0, 0], 2);
    item(FIRST, 1, [6, 0, 0, 0], 3);
    // First the colours of the letters, then those behind them, then the sizes.
    let sizes = (0..3).map(|n| (4, [n, 0, 0, 0]));
    let all = COLORS.iter().map(|c| (2, *c)).chain(COLORS.iter().map(|c| (3, *c))).chain(sizes);
    for ((kind, value), number) in all.zip(4..) {
        item(NEXT, kind, value, number);
    }
    block(0x1A, NEXT, &[2]);
    block(0x1C, NEXT, &[]);
    stream.chunks(56).map(|part| report(part.len() as u8, part)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        text.split_whitespace().map(|h| u8::from_str_radix(h, 16).unwrap()).collect()
    }

    const N: fn(f64) -> Window = Window::Number;

    #[test]
    fn autopilot_panel_of_an_airbus() {
        let mut f = Fcu { speed: N(250.0), heading: N(180.0), altitude: N(12000.0), ..Default::default() };
        let p = fcu(&f);
        assert_eq!(p[0][..25], hex("F0 00 00 31 10 BB 00 00 02 01 00 00 FF FF 02 00 00 20 00 00 00 00 00 00 00"));
        assert_eq!(p[0][25..42], hex("D6 BC FA 00 E6 AF 0F 00 66 AD AF AF 0F 00 00 00 00"));
        assert_eq!(p[1][..15], hex("F0 00 00 11 10 BB 00 00 03 01 00 00 FF FF 02"));
        assert!(p.iter().all(|p| p.len() == 64));

        // Mach: .78, with its point.
        (f.speed, f.mach) = (N(0.78), true);
        assert_eq!(fcu(&f)[0][25..28], hex("FA E1 FE"));
        // Down has a line, and up a plus.
        f.vs = N(-700.0);
        let down = fcu(&f)[0].clone();
        assert_eq!((down[37] & 0x10, down[39] & 0x10), (0x10, 0));
        f.vs = N(700.0);
        assert_eq!(fcu(&f)[0][39] & 0x10, 0x10);
        // What does not fit is not shown wrong.
        f.heading = N(1234.0);
        assert_eq!(fcu(&f)[0][31] & 0x0F, 0);
        f.heading = Window::Dashes;
        assert_eq!((fcu(&f)[0][30], fcu(&f)[0][29]), (0x40, 0x40));
    }

    #[test]
    fn altimeter_setting() {
        assert_eq!(baro(0x0D, Baro::Inches(29.92))[0][25..30], hex("3E FB 7B 3E 02"));
        assert_eq!(baro(0x0D, Baro::Inches(29.92))[0][..18], hex("F0 00 00 1A 0D BF 00 00 02 01 00 00 FF FF 1D 00 00 09"));
        assert_eq!(baro(0x0E, Baro::Hpa(1013.2))[0][25..30], [0x60, 0x7D, 0x60, 0x7A, 2]);
        assert_eq!(baro(0x0E, Baro::Standard)[0][29], 0);
    }

    #[test]
    fn autopilot_panel_of_a_boeing() {
        let p = Pap3 { course: [N(180.0); 2], speed: N(250.0), heading: N(90.0), altitude: N(12000.0), vs: Window::Blank, mach: false, labels: false };
        let out = pap3(&p);
        assert_eq!(out.len(), 4);
        assert_eq!(out[0][..18], hex("F0 00 00 38 0F BF 00 00 02 01 00 00 DF A2 50 00 00 B0"));
        let left = [0x35, 0x31, 0x2D, 0x29, 0x25, 0x21, 0x1D];
        let digit = |mask: u8, at: [usize; 7]| at.iter().enumerate().filter(|(_, a)| out[0][**a] & mask != 0).fold(0u8, |s, (i, _)| s | 1 << i);
        assert_eq!([0x80, 0x40, 0x20].map(|m| digit(m, left)), ['1', '8', '0'].map(segments));
        assert_eq!([0x08, 0x04, 0x02, 0x01].map(|m| digit(m, left)), [' ', '2', '5', '0'].map(segments));
        assert_eq!(out[3][0x1D..0x28], hex("0F BF 00 00 03 01 00 00 DF A2 50"));
        // Nothing in front of a low altitude.
        let low = pap3(&Pap3 { altitude: N(400.0), ..p });
        assert_eq!(low[0][0x32] & 0x06, 0);
    }

    #[test]
    fn trim_of_the_throttle() {
        let p = trim(N(-1.2)).remove(0);
        let place = |k: u8| [53, 49, 45, 41, 37, 33, 29].iter().enumerate().fold(0u8, |s, (i, at): (usize, &usize)| s | (p[*at] >> k & 1) << i);
        assert_eq!([place(0), place(1), place(2), place(3)], ['L', ' ', '1', '2'].map(segments));
        assert_eq!(trim(Window::Blank)[0][25], 0);
    }

    #[test]
    fn text_of_a_cdu() {
        let mut cells = vec![EMPTY; COLUMNS * ROWS];
        cells[0] = Cell { char: 'A', color: Color::Green, small: true };
        let p = cdu(&cells);
        assert_eq!((p.len(), p[0].len()), (16, 64));
        assert_eq!(p[0][..7], [0xF2, 0xEF, 0x01, b'A', 0x42, 0, b' ']);
        cells[1].char = '☐';
        cells[2].char = '€';
        let p = cdu(&cells);
        assert_eq!(p[0][6..12], [0xE2, 0x98, 0x90, 0x42, 0, b' ']);
    }

    #[test]
    fn start_of_a_cdu() {
        let p = cdu_start(0x32);
        assert_eq!((p.len(), p[0][3], p[16][3]), (17, 0x38, 0x12));
        assert_eq!(p[0][4..60], hex("32 bb 00 00 1e 01 00 00 c4 24 0a 00 00 00 00 00 00 32 bb 00 00 18 01 00 00 c4 24 0a 00 00 08 00 00 00 34 00 18 00 0e 00 18 00 32 bb 00 00 19 01 00 00 c4 24 0a 00 00 0e"));
        assert_eq!(p[4][4..60], hex("00 00 00 00 32 bb 00 00 19 01 00 00 76 72 19 00 00 0e 00 00 00 02 00 3d ff 00 ff 08 00 00 00 00 00 00 00 32 bb 00 00 19 01 00 00 76 72 19 00 00 0e 00 00 00 02 00 ff 63"));
        assert_eq!(p[16][4..22], hex("02 32 bb 00 00 1c 01 00 00 76 72 19 00 00 00 00 00 00"));
    }
}
