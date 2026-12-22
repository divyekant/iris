//! USD amounts as text and as whole micro-USD.

/// A decimal USD amount from 0 to `max_usd`, with at most 6 decimals, as
/// micro-USD. It refuses a sign, an exponent, `inf` and `NaN`.
pub fn parse_usd(text: &str, max_usd: u64) -> Result<u64, String> {
    let bad =
        || format!("`{text}` is not an amount from 0 to {max_usd} USD with at most 6 decimals");
    let (whole, frac) = text.split_once('.').unwrap_or((text, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || whole.len() > 12 || frac.len() > 6 || !digits(whole) || !digits(frac) {
        return Err(bad());
    }
    if text.ends_with('.') {
        return Err(bad());
    }
    let whole: u64 = whole.parse().map_err(|_| bad())?;
    let frac: u64 = format!("{frac:0<6}").parse().map_err(|_| bad())?;
    let micro = whole
        .checked_mul(1_000_000)
        .and_then(|w| w.checked_add(frac))
        .ok_or_else(bad)?;
    if micro > max_usd * 1_000_000 {
        return Err(bad());
    }
    Ok(micro)
}

/// Micro-USD as USD text, for example `1.25`.
pub fn usd(micro: i64) -> String {
    let sign = if micro < 0 { "-" } else { "" };
    let m = micro.unsigned_abs();
    let frac = format!("{:06}", m % 1_000_000);
    let frac = frac.trim_end_matches('0');
    if frac.is_empty() {
        format!("{sign}{}", m / 1_000_000)
    } else {
        format!("{sign}{}.{frac}", m / 1_000_000)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_parse_with_bounds() {
        assert_eq!(parse_usd("0", 1000), Ok(0));
        assert_eq!(parse_usd("4", 1000), Ok(4_000_000));
        assert_eq!(parse_usd("0.000001", 1000), Ok(1));
        assert_eq!(parse_usd("1000", 1000), Ok(1_000_000_000));
        assert_eq!(parse_usd("12.5", 1000), Ok(12_500_000));
        for bad in [
            "-1",
            "+1",
            "1e3",
            "1e309",
            "inf",
            "NaN",
            "",
            ".5",
            "5.",
            "1.1234567",
            "1000.000001",
            "1001",
            "1 0",
            "0x10",
            "99999999999999999999",
        ] {
            assert!(parse_usd(bad, 1000).is_err(), "{bad}");
        }
    }

    #[test]
    fn usd_text() {
        assert_eq!(usd(0), "0");
        assert_eq!(usd(1_250_000), "1.25");
        assert_eq!(usd(1), "0.000001");
        assert_eq!(usd(-5_000_000), "-5");
    }

    /// A small xorshift generator with a fixed seed, so a failure repeats.
    struct Rng(u64);

    impl Rng {
        fn below(&mut self, n: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % n.max(1)
        }
    }

    /// Property: each amount in micro-USD gives back the same amount through
    /// its text, inside the bound only; random text gives an amount inside
    /// the bound or an error.
    #[test]
    fn property_amounts() {
        let mut rng = Rng(0x2545_F491_4F6C_DD1D);
        for _ in 0..20_000 {
            let max = rng.below(100_001);
            let micro = rng.below(max * 1_000_000 + 2_000_000);
            let got = parse_usd(&usd(micro as i64), max);
            if micro <= max * 1_000_000 {
                assert_eq!(got, Ok(micro), "{micro} {max}");
            } else {
                assert!(got.is_err(), "{micro} {max}");
            }
        }
        let chars = b"0123456789.-+e ";
        for _ in 0..20_000 {
            let n = rng.below(16) as usize;
            let s: String = (0..n)
                .map(|_| chars[rng.below(chars.len() as u64) as usize] as char)
                .collect();
            if let Ok(v) = parse_usd(&s, 1000) {
                assert!(v <= 1_000_000_000, "{s}");
                assert!(s.bytes().all(|b| b.is_ascii_digit() || b == b'.'), "{s}");
                assert_eq!(parse_usd(&usd(v as i64), 1000), Ok(v), "{s}");
            }
        }
    }
}
