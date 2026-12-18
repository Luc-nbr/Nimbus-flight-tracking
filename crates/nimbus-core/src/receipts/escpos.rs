//! ESC/POS: the command language of receipt printers (Epson TM series and
//! the many compatible 58/80 mm printers). Text goes in the printer's own
//! font (code page 437); the airline logo is sent as a raster image.

use serde::{Deserialize, Serialize};

use super::style::{Font, HeadingStyle, SlipStyle, TextSize, TitleSize};
use super::{Line, Receipt};

const ESC: u8 = 0x1B;
const GS: u8 = 0x1D;
const LF: u8 = 0x0A;

/// A 1-bit image: `width` is a multiple of 8, rows are packed MSB first, 1 = black.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    /// Packed rows, base64 in JSON (for the on-screen preview).
    #[serde(with = "b64")]
    pub data: Vec<u8>,
}

mod b64 {
    use base64::Engine as _;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&base64::engine::general_purpose::STANDARD.encode(v))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let s = String::deserialize(d)?;
        base64::engine::general_purpose::STANDARD.decode(s).map_err(serde::de::Error::custom)
    }
}

impl Bitmap {
    fn bytes_per_row(&self) -> usize {
        (self.width / 8) as usize
    }

    #[cfg(test)]
    fn black(&self, x: u32, y: u32) -> bool {
        let i = y as usize * self.bytes_per_row() + (x / 8) as usize;
        self.data[i] & (0x80 >> (x % 8)) != 0
    }
}

/// How the printer is set up, and how the slips look.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PrintLayout {
    /// Characters per line in the style's font (48 on 80 mm in font A).
    pub cols: usize,
    /// Printable width in dots (576 on 80 mm, 384 on 58 mm).
    pub dots: u32,
    /// Cut the paper after each slip (printers with a cutter).
    pub cut: bool,
    /// Empty lines before the cut, so the slip clears the cutter.
    pub feed: u8,
    pub style: SlipStyle,
}

impl PrintLayout {
    /// The default style on this paper.
    pub fn for_paper(mm: u32) -> PrintLayout {
        PrintLayout::new(mm, SlipStyle::default())
    }

    pub fn new(mm: u32, style: SlipStyle) -> PrintLayout {
        PrintLayout { cols: style.cols(mm), dots: if mm <= 58 { 384 } else { 576 }, cut: true, feed: 4, style }
    }

    /// The logo's box in dots for this paper and style.
    pub fn logo_box(&self) -> (u32, u32) {
        let (share, h) = self.style.logo_box();
        ((self.dots as f32 * share) as u32, h)
    }
}

/// The airline logo from a PNG: transparent edges cropped, scaled to fit
/// `max_w` × `max_h` dots and dithered to black and white.
pub fn logo_from_png(png_bytes: &[u8], max_w: u32, max_h: u32) -> Option<Bitmap> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    let (w, h) = (info.width as usize, info.height as usize);
    let px = &buf[..info.buffer_size()];
    let channels = match info.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return None,
    };
    // Darkness 0..1 per pixel, over white paper.
    let dark: Vec<f32> = px
        .chunks_exact(channels)
        .map(|p| {
            let (lum, a) = match channels {
                1 => (p[0] as f32, 255.0),
                2 => (p[0] as f32, p[1] as f32),
                3 => (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32, 255.0),
                _ => (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32, p[3] as f32),
            };
            let a = a / 255.0;
            let on_white = lum * a + 255.0 * (1.0 - a);
            1.0 - on_white / 255.0
        })
        .collect();
    gray_to_bitmap(&dark, w, h, max_w, max_h)
}

/// Crop, scale and dither a darkness map (0 = white, 1 = black).
pub fn gray_to_bitmap(dark: &[f32], w: usize, h: usize, max_w: u32, max_h: u32) -> Option<Bitmap> {
    if w == 0 || h == 0 || dark.len() < w * h {
        return None;
    }
    // Crop to what is on the paper.
    let ink = |x: usize, y: usize| dark[y * w + x] > 0.04;
    let rows: Vec<usize> = (0..h).filter(|&y| (0..w).any(|x| ink(x, y))).collect();
    let cols: Vec<usize> = (0..w).filter(|&x| (0..h).any(|y| ink(x, y))).collect();
    let (y0, y1) = (*rows.first()?, *rows.last()?);
    let (x0, x1) = (*cols.first()?, *cols.last()?);
    let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
    // Scale to fit, never up by more than 3x.
    let scale = (max_w as f32 / cw as f32).min(max_h as f32 / ch as f32).min(3.0);
    let ow = ((cw as f32 * scale).round() as usize).max(8);
    let oh = ((ch as f32 * scale).round() as usize).max(1);
    // Box filter: average the source pixels under each output pixel.
    let mut g = vec![0.0f32; ow * oh];
    for oy in 0..oh {
        let sy0 = y0 + (oy as f32 / scale) as usize;
        let sy1 = (y0 + (((oy + 1) as f32 / scale).ceil() as usize)).min(y1 + 1).max(sy0 + 1);
        for ox in 0..ow {
            let sx0 = x0 + (ox as f32 / scale) as usize;
            let sx1 = (x0 + (((ox + 1) as f32 / scale).ceil() as usize)).min(x1 + 1).max(sx0 + 1);
            let (mut sum, mut cnt) = (0.0, 0.0);
            for sy in sy0..sy1.min(h) {
                for sx in sx0..sx1.min(w) {
                    sum += dark[sy * w + sx];
                    cnt += 1.0;
                }
            }
            g[oy * ow + ox] = if cnt > 0.0 { sum / cnt } else { 0.0 };
        }
    }
    // Light colours (most logos) print too pale on thermal paper: darken them.
    for v in g.iter_mut() {
        *v = (*v * 1.6).min(1.0);
    }
    // Floyd–Steinberg dithering.
    let width = (ow as u32).div_ceil(8) * 8;
    let bpr = (width / 8) as usize;
    let mut data = vec![0u8; bpr * oh];
    for y in 0..oh {
        for x in 0..ow {
            let old = g[y * ow + x];
            let on = old >= 0.5;
            if on {
                data[y * bpr + x / 8] |= 0x80 >> (x % 8);
            }
            let err = old - if on { 1.0 } else { 0.0 };
            let mut add = |xx: isize, yy: usize, f: f32| {
                if xx >= 0 && (xx as usize) < ow && yy < oh {
                    g[yy * ow + xx as usize] += err * f;
                }
            };
            add(x as isize + 1, y, 7.0 / 16.0);
            add(x as isize - 1, y + 1, 3.0 / 16.0);
            add(x as isize, y + 1, 5.0 / 16.0);
            add(x as isize + 1, y + 1, 1.0 / 16.0);
        }
    }
    Some(Bitmap { width, height: oh as u32, data })
}

/// Text in code page 437 (the default of ESC/POS printers): degree sign and
/// common accents kept, anything else as '?'.
pub fn to_cp437(s: &str) -> Vec<u8> {
    s.chars()
        .map(|c| match c {
            ' '..='~' => c as u8,
            '°' => 0xF8,
            'é' => 0x82,
            'è' => 0x8A,
            'ë' => 0x89,
            'ê' => 0x88,
            'á' => 0xA0,
            'à' => 0x85,
            'ä' => 0x84,
            'â' => 0x83,
            'í' => 0xA1,
            'ï' => 0x8B,
            'ó' => 0xA2,
            'ö' => 0x94,
            'ô' => 0x93,
            'ú' => 0xA3,
            'ü' => 0x81,
            'ç' => 0x87,
            'ñ' => 0xA4,
            'Ä' => 0x8E,
            'Ö' => 0x99,
            'Ü' => 0x9A,
            'É' => 0x90,
            'ß' => 0xE1,
            '─' => 0xC4,
            '═' => 0xCD,
            _ => b'?',
        })
        .collect()
}

fn raster(out: &mut Vec<u8>, b: &Bitmap) {
    // GS v 0: print raster bit image, normal density.
    let bpr = b.bytes_per_row() as u16;
    let h = b.height as u16;
    out.extend_from_slice(&[GS, b'v', b'0', 0, (bpr & 0xFF) as u8, (bpr >> 8) as u8, (h & 0xFF) as u8, (h >> 8) as u8]);
    out.extend_from_slice(&b.data);
}

/// The printer commands for these slips, each one cut off on its own.
pub fn encode(receipts: &[Receipt], layout: PrintLayout, logo: Option<&Bitmap>) -> Vec<u8> {
    let st = layout.style;
    // GS ! sizes: body text (double height when tall), titles (2x or 3x).
    let body: u8 = if st.size == TextSize::Tall { 0x01 } else { 0x00 };
    let title: u8 = match st.titles {
        TitleSize::Normal => body,
        TitleSize::Large => 0x11,
        TitleSize::Huge => 0x22,
    };
    let base_bold = st.bold as u8;
    let font: u8 = match st.font {
        Font::Standard => 0,
        Font::Compact => 1,
    };
    let (_, rule) = st.rule_char();
    let rule_line = |out: &mut Vec<u8>| {
        out.extend(std::iter::repeat_n(rule, layout.cols));
        out.push(LF);
    };

    // Reset; code page 437; font; line spacing; body size; base weight.
    let mut out = vec![ESC, b'@', ESC, b't', 0];
    out.extend_from_slice(&[ESC, b'M', font, ESC, b'3', st.line_dots(), GS, b'!', body, ESC, b'E', base_bold]);
    for r in receipts {
        for line in &r.lines {
            match line {
                Line::Logo { fallback } => {
                    out.extend_from_slice(&[ESC, b'a', 1]);
                    match logo {
                        Some(b) => {
                            raster(&mut out, b);
                            out.push(LF);
                        }
                        None if !fallback.is_empty() => {
                            // The airline code, as large as the title or larger.
                            let size = if st.titles == TitleSize::Huge { 0x33 } else { 0x22 };
                            out.extend_from_slice(&[ESC, b'E', 1, GS, b'!', size]);
                            out.extend(to_cp437(fallback));
                            out.push(LF);
                            out.extend_from_slice(&[GS, b'!', body, ESC, b'E', base_bold]);
                        }
                        None => {}
                    }
                    out.extend_from_slice(&[ESC, b'a', 0]);
                }
                Line::Big { text } => {
                    out.extend_from_slice(&[ESC, b'a', 1, ESC, b'E', 1, GS, b'!', title]);
                    out.extend(to_cp437(text));
                    out.push(LF);
                    out.extend_from_slice(&[GS, b'!', body, ESC, b'E', base_bold, ESC, b'a', 0]);
                }
                Line::Center { text, bold } => {
                    out.extend_from_slice(&[ESC, b'a', 1, ESC, b'E', (*bold as u8) | base_bold]);
                    out.extend(to_cp437(text));
                    out.push(LF);
                    out.extend_from_slice(&[ESC, b'E', base_bold, ESC, b'a', 0]);
                }
                Line::Heading { text } => {
                    out.push(LF);
                    if st.headings == HeadingStyle::Framed {
                        rule_line(&mut out);
                    }
                    out.extend_from_slice(&[ESC, b'E', 1]);
                    match st.headings {
                        HeadingStyle::Bar => out.extend_from_slice(&[GS, b'B', 1]),
                        HeadingStyle::Underline => out.extend_from_slice(&[ESC, b'-', 2]),
                        _ => {}
                    }
                    out.extend(to_cp437(text));
                    match st.headings {
                        HeadingStyle::Bar => out.extend_from_slice(&[GS, b'B', 0]),
                        HeadingStyle::Underline => out.extend_from_slice(&[ESC, b'-', 0]),
                        _ => {}
                    }
                    out.push(LF);
                    out.extend_from_slice(&[ESC, b'E', base_bold]);
                    if st.headings == HeadingStyle::Framed {
                        rule_line(&mut out);
                    }
                }
                Line::Text { text, bold } => {
                    let weight = (*bold as u8) | base_bold;
                    if weight != base_bold {
                        out.extend_from_slice(&[ESC, b'E', weight]);
                    }
                    out.extend(to_cp437(text));
                    out.push(LF);
                    if weight != base_bold {
                        out.extend_from_slice(&[ESC, b'E', base_bold]);
                    }
                }
                Line::Rule => rule_line(&mut out),
                Line::Space => out.push(LF),
            }
        }
        // Feed the slip past the cutter, then cut (partial cut, GS V 66).
        out.extend_from_slice(&[ESC, b'd', layout.feed]);
        if layout.cut {
            out.extend_from_slice(&[GS, b'V', 66, 0]);
        }
    }
    // Back to the printer's own line spacing.
    out.extend_from_slice(&[ESC, b'2']);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::receipts::{DocKind, Line, Receipt};

    #[test]
    fn crops_scales_and_dithers() {
        // A 20x10 image with a black 10x4 block in the middle, white around it.
        let (w, h) = (20, 10);
        let mut g = vec![0.0; w * h];
        for y in 3..7 {
            for x in 5..15 {
                g[y * w + x] = 1.0;
            }
        }
        let b = gray_to_bitmap(&g, w, h, 40, 40).unwrap();
        // Cropped to 10x4, scaled 3x (the cap) to 30x12, width padded to 32.
        assert_eq!((b.width, b.height), (32, 12));
        assert!(b.black(0, 0) && b.black(29, 11));
        assert!(!b.black(31, 0), "padding stays white");
        assert!(gray_to_bitmap(&vec![0.0; 16], 4, 4, 10, 10).is_none(), "a blank image has nothing to print");
    }

    #[test]
    fn encodes_styles_logo_and_cut() {
        let r = Receipt {
            kind: DocKind::Loadsheet,
            title: "Loadsheet".into(),
            lines: vec![Line::Logo { fallback: "KLM".into() }, Line::Big { text: "LOADSHEET".into() }, Line::Text { text: "ZFW 61°".into(), bold: true }, Line::Rule],
        };
        let layout = PrintLayout::for_paper(80);
        let bytes = encode(std::slice::from_ref(&r), layout, None);
        assert_eq!(&bytes[..2], &[ESC, b'@']);
        assert!(bytes.windows(3).any(|w| w == b"KLM"), "fallback code printed");
        assert!(bytes.windows(4).any(|w| w == [b'6', b'1', 0xF8, LF]), "degree sign in CP437");
        assert!(bytes.windows(48).any(|w| w.iter().all(|&c| c == b'-')), "rule is 48 wide on 80 mm");
        assert_eq!(&bytes[bytes.len() - 6..], &[GS, b'V', 66, 0, ESC, b'2']);
        let logo = Bitmap { width: 8, height: 2, data: vec![0xFF, 0x00] };
        let bytes = encode(&[r], layout, Some(&logo));
        assert!(bytes.windows(10).any(|w| w == [GS, b'v', b'0', 0, 1, 0, 2, 0, 0xFF, 0x00]));
    }

    #[test]
    fn follows_the_style() {
        use crate::receipts::style::{Preset, RuleStyle};
        let r = Receipt {
            kind: DocKind::Ofp,
            title: "OFP".into(),
            lines: vec![Line::Heading { text: "FUEL".into() }, Line::Text { text: "TAXI".into(), bold: false }, Line::Rule],
        };
        let has = |b: &[u8], seq: &[u8]| b.windows(seq.len()).any(|w| w == seq);

        // Clear (default): bold everywhere, no reverse bar.
        let clear = encode(std::slice::from_ref(&r), PrintLayout::for_paper(80), None);
        assert!(has(&clear, &[ESC, b'E', 1]) && !has(&clear, &[GS, b'B', 1]));
        // Black bars.
        let bars = encode(std::slice::from_ref(&r), PrintLayout::new(80, Preset::Bars.style()), None);
        assert!(has(&bars, &[GS, b'B', 1]) && has(&bars, &[GS, b'B', 0]));
        // ACARS: font B, 64 columns, compact line spacing.
        let acars = PrintLayout::new(80, Preset::Acars.style());
        let b = encode(std::slice::from_ref(&r), acars, None);
        assert_eq!(acars.cols, 64);
        assert!(has(&b, &[ESC, b'M', 1, ESC, b'3', 19]));
        // Large print: tall body text, underlined headings, double line rules.
        let large = PrintLayout::new(80, Preset::LargePrint.style());
        let b = encode(std::slice::from_ref(&r), large, None);
        assert!(has(&b, &[GS, b'!', 0x01]) && has(&b, &[ESC, b'-', 2]));
        assert!(has(&b, &[0xCD; 48]), "double line rule");
        // Airline: framed headings, solid rules around the heading.
        let mut airline = Preset::Airline.style();
        airline.rules = RuleStyle::Line;
        let b = encode(&[r], PrintLayout::new(58, airline), None);
        assert!(has(&b, &[[0xC4; 32].as_slice(), &[LF, ESC, b'E', 1]].concat()), "rule above the heading");
    }
}
