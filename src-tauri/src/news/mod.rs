//! GitHub's public news: parsing its RSS feed into posts with sanitized bodies.

pub mod check;
pub mod fetch;
pub mod parse;
pub mod sanitize;

use chrono::{DateTime, Utc};
use serde::Serialize;
use ts_rs::TS;

/// Which GitHub feed a post comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum Source {
    Changelog,
    Blog,
}

impl Source {
    /// The value stored in the `source` column.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Changelog => "changelog",
            Self::Blog => "blog",
        }
    }

    pub fn from_column(value: &str) -> Option<Self> {
        match value {
            "changelog" => Some(Self::Changelog),
            "blog" => Some(Self::Blog),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedPost {
    pub source: Source,
    pub guid: String,
    pub title: String,
    pub url: String,
    pub published_at: DateTime<Utc>,
    /// The changelog post type, or the blog section's display name.
    pub kind: Option<String>,
    pub labels: Vec<String>,
    /// Already passed through `sanitize::sanitize_post_html`.
    pub body_html: String,
}
