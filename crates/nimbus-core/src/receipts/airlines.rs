//! ICAO → IATA airline codes, to find an airline's logo online (logo sites are
//! keyed by the two-letter IATA code; SimBrief gives the three-letter ICAO
//! code). Airlines not listed here can still get a logo from the pilot's own
//! logo folder.

const AIRLINES: &[(&str, &str)] = &[
    // Europe
    ("KLM", "KL"), ("TRA", "HV"), ("AFR", "AF"), ("DLH", "LH"), ("BAW", "BA"), ("EZY", "U2"), ("EJU", "EC"), ("EZS", "DS"),
    ("RYR", "FR"), ("WZZ", "W6"), ("VLG", "VY"), ("IBE", "IB"), ("IBS", "I2"), ("AEA", "UX"), ("TAP", "TP"), ("SWR", "LX"),
    ("AUA", "OS"), ("BEL", "SN"), ("SAS", "SK"), ("FIN", "AY"), ("NAX", "DY"), ("NOZ", "DY"), ("ICE", "FI"), ("EIN", "EI"),
    ("AZA", "AZ"), ("ITY", "AZ"), ("LOT", "LO"), ("CSA", "OK"), ("THY", "TK"), ("PGT", "PC"), ("AEE", "A3"), ("TVS", "QS"),
    ("CFG", "DE"), ("EWG", "EW"), ("TUI", "X3"), ("TFL", "OR"), ("JAF", "TB"), ("TVF", "TO"), ("BCS", "QY"), ("VIR", "VS"),
    ("SHT", "BA"), ("EXS", "LS"), ("TOM", "BY"), ("LOG", "LM"), ("CLH", "CL"), ("EDW", "WK"), ("CTN", "OU"), ("ROT", "RO"),
    ("BTI", "BT"), ("LGL", "LG"), ("TAR", "TU"), ("RAM", "AT"), ("MSR", "MS"), ("ELY", "LY"), ("AFL", "SU"),
    ("SDM", "FV"), ("SBI", "S7"), ("UTA", "UT"), ("AUI", "PS"), ("BRU", "B2"), ("SXS", "XQ"),
    ("VOE", "V7"), ("HOP", "A5"), ("WIF", "WF"), ("BCY", "WX"), ("DLA", "EN"), ("GWI", "4U"),
    ("KLC", "WA"), ("ENT", "E4"),
    // Middle East, Africa
    ("UAE", "EK"), ("QTR", "QR"), ("ETD", "EY"), ("SVA", "SV"), ("GFA", "GF"), ("OMA", "WY"), ("KAC", "KU"), ("RJA", "RJ"),
    ("FDB", "FZ"), ("ABY", "G9"), ("MEA", "ME"), ("IAW", "IA"), ("IRA", "IR"), ("ETH", "ET"), ("KQA", "KQ"), ("SAA", "SA"),
    ("RWD", "WB"), ("DAH", "AH"), ("SFR", "FA"), ("JZR", "J9"), ("FAD", "F3"), ("KNE", "XY"),
    // Asia, Pacific
    ("SIA", "SQ"), ("CPA", "CX"), ("JAL", "JL"), ("ANA", "NH"), ("KAL", "KE"), ("AAR", "OZ"), ("CCA", "CA"),
    ("CES", "MU"), ("CSN", "CZ"), ("CHH", "HU"), ("CXA", "MF"), ("EVA", "BR"), ("CAL", "CI"), ("THA", "TG"),
    ("MAS", "MH"), ("GIA", "GA"), ("PAL", "PR"), ("VNA", "VN"), ("AIC", "AI"), ("IGO", "6E"), ("AXB", "IX"), ("SEJ", "SG"),
    ("QFA", "QF"), ("JST", "JQ"), ("VOZ", "VA"), ("ANZ", "NZ"), ("FJI", "FJ"), ("AXM", "AK"), ("TGW", "TR"), ("CEB", "5J"),
    ("APJ", "MM"), ("JJP", "GK"), ("SKY", "BC"), ("TTW", "IT"), ("VJC", "VJ"), ("PIA", "PK"), ("ALK", "UL"), ("BBC", "BG"),
    ("UZB", "HY"), ("KZR", "KC"),
    // Americas
    ("AAL", "AA"), ("DAL", "DL"), ("UAL", "UA"), ("SWA", "WN"), ("JBU", "B6"), ("ASA", "AS"), ("HAL", "HA"), ("NKS", "NK"),
    ("FFT", "F9"), ("AAY", "G4"), ("SCX", "SY"), ("SKW", "OO"), ("RPA", "YX"), ("ENY", "MQ"), ("EDV", "9E"), ("ASH", "YV"),
    ("JIA", "OH"), ("PDT", "PT"), ("QXE", "QX"), ("ACA", "AC"), ("JZA", "QK"), ("ROU", "RV"), ("WJA", "WS"), ("WEN", "WR"),
    ("TSC", "TS"), ("POE", "PD"), ("FLE", "F8"), ("AMX", "AM"), ("VOI", "Y4"), ("VIV", "VB"), ("CMP", "CM"), ("AVA", "AV"),
    ("LAN", "LA"), ("TAM", "JJ"), ("LPE", "LP"), ("GLO", "G3"), ("AZU", "AD"), ("ARG", "AR"), ("SKU", "H2"), ("JAT", "JA"),
    ("BWA", "BW"), ("CUB", "CU"),
    // Cargo
    ("FDX", "FX"), ("UPS", "5X"), ("GTI", "5Y"), ("CLX", "CV"), ("BOX", "3S"), ("DHK", "D0"), ("ABW", "RU"), ("CKS", "K4"),
    ("MPH", "MP"), ("NCA", "KZ"), ("GEC", "LH"), ("CKK", "CK"),
];

/// The IATA code of an airline, from its ICAO code ("KLM" → "KL").
pub fn iata(icao: &str) -> Option<&'static str> {
    let icao = icao.trim().to_ascii_uppercase();
    AIRLINES.iter().find(|(i, _)| *i == icao).map(|(_, a)| *a)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_icao_to_iata() {
        assert_eq!(iata("KLM"), Some("KL"));
        assert_eq!(iata("baw"), Some("BA"));
        assert_eq!(iata("XXX"), None);
    }
}
