//! The text formats for times in the database and in what the UI receives. Both are RFC 3339 in
//! UTC with a trailing `Z` and a fixed number of fraction digits, so SQL can compare and sort them
//! as text. Extra digits are cut, never rounded.

use jiff::Timestamp;

/// Whole seconds: `2026-11-16T06:00:00Z`.
pub fn rfc3339_secs(time: Timestamp) -> String {
    format!("{time:.0}")
}

/// Exactly three fraction digits: `2026-11-16T06:00:00.000Z`.
pub fn rfc3339_millis(time: Timestamp) -> String {
    format!("{time:.3}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_keep_a_fixed_number_of_digits_and_cut_the_rest() {
        for (time, secs, millis) in [
            (
                "2026-11-16T06:00:59.999999999Z",
                "2026-11-16T06:00:59Z",
                "2026-11-16T06:00:59.999Z",
            ),
            (
                "2026-11-16T06:00:59.5Z",
                "2026-11-16T06:00:59Z",
                "2026-11-16T06:00:59.500Z",
            ),
            (
                "2026-11-16T06:00:59Z",
                "2026-11-16T06:00:59Z",
                "2026-11-16T06:00:59.000Z",
            ),
        ] {
            let time: Timestamp = time.parse().unwrap();
            assert_eq!(rfc3339_secs(time), secs);
            assert_eq!(rfc3339_millis(time), millis);
        }
    }
}
