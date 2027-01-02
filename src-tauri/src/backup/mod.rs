//! The versioned JSON backup of the active account: building one from the database and validating
//! and merging one into it. Pure data code with no Tauri types.

pub mod export;
pub mod format;
pub mod import;
#[cfg(test)]
mod sample_tests;
