//! How the slips look on paper: font, letter size, bold, headings, rules,
//! line spacing, title and logo size. Ready-made presets, or the pilot's own
//! mix. The printer (escpos) and the on-screen preview both follow it.

use serde::{Deserialize, Serialize};

/// The printer's built-in fonts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Font {
    /// 12 × 24 dots: 48 characters on 80 mm.
    #[default]
    Standard,
    /// 9 × 17 dots: 64 characters on 80 mm.
    Compact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum TextSize {
    #[default]
    Normal,
    /// Double height, same width: easier to read, twice the paper.
    Tall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum HeadingStyle {
    /// White on a black bar (can bleed on some thermal printers).
    Bar,
    /// "== WEIGHTS ======".
    #[default]
    Double,
    /// Bold and underlined.
    Underline,
    /// Bold, between two rules.
    Framed,
    /// Just bold.
    Plain,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum RuleStyle {
    #[default]
    Dashes,
    Dots,
    Equals,
    /// A solid line (box drawing ─).
    Line,
    /// A double line (box drawing ═).
    DoubleLine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Spacing {
    Compact,
    #[default]
    Normal,
    Relaxed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum TitleSize {
    /// Bold, body size.
    Normal,
    /// Double width and height.
    #[default]
    Large,
    /// Triple width and height.
    Huge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum LogoSize {
    Small,
    #[default]
    Medium,
    Large,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SlipStyle {
    pub font: Font,
    pub size: TextSize,
    /// All text bold: darker print, easier to read on thermal paper.
    pub bold: bool,
    pub headings: HeadingStyle,
    pub rules: RuleStyle,
    pub spacing: Spacing,
    pub titles: TitleSize,
    pub logo: LogoSize,
}

impl Default for SlipStyle {
    fn default() -> Self {
        Preset::Clear.style()
    }
}

/// Ready-made looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Preset {
    /// Easy to read: bold text, double-rule headings.
    Clear,
    /// Like an airline's dispatch printout: solid lines, framed headings.
    Airline,
    /// Like a cockpit ACARS printer: small font, plain and compact.
    Acars,
    /// Tall bold letters and big titles.
    LargePrint,
    /// Black heading bars.
    Bars,
    /// A typewriter-like slip: dotted rules, underlined headings, airy.
    Classic,
}

impl Preset {
    pub const ALL: [Preset; 6] = [Preset::Clear, Preset::Airline, Preset::Acars, Preset::LargePrint, Preset::Bars, Preset::Classic];

    pub fn style(self) -> SlipStyle {
        let base = SlipStyle {
            font: Font::Standard,
            size: TextSize::Normal,
            bold: false,
            headings: HeadingStyle::Double,
            rules: RuleStyle::Dashes,
            spacing: Spacing::Normal,
            titles: TitleSize::Large,
            logo: LogoSize::Medium,
        };
        match self {
            Preset::Clear => SlipStyle { bold: true, ..base },
            Preset::Airline => SlipStyle { headings: HeadingStyle::Framed, rules: RuleStyle::Line, ..base },
            Preset::Acars => SlipStyle {
                font: Font::Compact,
                headings: HeadingStyle::Plain,
                spacing: Spacing::Compact,
                titles: TitleSize::Normal,
                logo: LogoSize::Small,
                ..base
            },
            Preset::LargePrint => SlipStyle {
                size: TextSize::Tall,
                bold: true,
                headings: HeadingStyle::Underline,
                rules: RuleStyle::DoubleLine,
                spacing: Spacing::Relaxed,
                titles: TitleSize::Huge,
                logo: LogoSize::Large,
                ..base
            },
            Preset::Bars => SlipStyle { headings: HeadingStyle::Bar, ..base },
            Preset::Classic => SlipStyle { headings: HeadingStyle::Underline, rules: RuleStyle::Dots, spacing: Spacing::Relaxed, ..base },
        }
    }
}

impl SlipStyle {
    /// Characters per line on this paper.
    pub fn cols(&self, paper_mm: u32) -> usize {
        match (self.font, paper_mm <= 58) {
            (Font::Standard, false) => 48,
            (Font::Standard, true) => 32,
            (Font::Compact, false) => 64,
            (Font::Compact, true) => 42,
        }
    }

    /// How many times wider than body text a title is.
    pub fn title_scale(&self) -> usize {
        match self.titles {
            TitleSize::Normal => 1,
            TitleSize::Large => 2,
            TitleSize::Huge => 3,
        }
    }

    /// A heading as printed, at most `cols` wide.
    pub fn heading_text(&self, text: &str, cols: usize) -> String {
        let t = text.to_uppercase();
        let fit = |s: String| -> String { s.chars().take(cols).collect() };
        match self.headings {
            HeadingStyle::Bar => {
                let t = fit(format!(" {t}"));
                format!("{t:<cols$}")
            }
            HeadingStyle::Double => {
                let mut t = fit(format!("== {t} "));
                let fill = cols - t.chars().count();
                t.extend(std::iter::repeat_n('=', fill));
                t
            }
            _ => fit(t),
        }
    }

    /// The rule's character: on screen, and in the printer's code page 437.
    pub fn rule_char(&self) -> (char, u8) {
        match self.rules {
            RuleStyle::Dashes => ('-', b'-'),
            RuleStyle::Dots => ('.', b'.'),
            RuleStyle::Equals => ('=', b'='),
            RuleStyle::Line => ('─', 0xC4),
            RuleStyle::DoubleLine => ('═', 0xCD),
        }
    }

    /// Line feed in printer dots: the letter height plus some air.
    pub fn line_dots(&self) -> u8 {
        let letter = match self.font {
            Font::Standard => 24,
            Font::Compact => 17,
        } * if self.size == TextSize::Tall { 2 } else { 1 };
        let air = match self.spacing {
            Spacing::Compact => 2,
            Spacing::Normal => 8,
            Spacing::Relaxed => 16,
        };
        letter + air
    }

    /// The logo's box: (share of the paper width, maximum height in dots).
    pub fn logo_box(&self) -> (f32, u32) {
        match self.logo {
            LogoSize::Small => (0.4, 90),
            LogoSize::Medium => (0.7, 150),
            LogoSize::Large => (0.95, 230),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn styles_size_and_decorate() {
        let clear = SlipStyle::default();
        assert_eq!(clear, Preset::Clear.style());
        assert!(clear.bold);
        assert_eq!((clear.cols(80), clear.cols(58)), (48, 32));
        assert_eq!((Preset::Acars.style().cols(80), Preset::Acars.style().cols(58)), (64, 42));
        assert_eq!(clear.heading_text("Fuel", 20), "== FUEL ============");
        assert_eq!(Preset::Bars.style().heading_text("Fuel", 10), " FUEL     ");
        assert_eq!(Preset::Airline.style().heading_text("Fuel (kg)", 6), "FUEL (");
        assert_eq!(Preset::LargePrint.style().line_dots(), 64);
        // Settings saved before a field existed keep the rest.
        let s: SlipStyle = serde_json::from_str(r#"{"font":"compact"}"#).unwrap();
        assert_eq!((s.font, s.bold), (Font::Compact, true));
    }
}
