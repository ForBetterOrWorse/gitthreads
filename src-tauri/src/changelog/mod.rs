//! GitHub's public changelog: parsing its RSS feed into posts with sanitized bodies.

pub mod check;
pub mod fetch;
pub mod parse;
pub mod sanitize;

use chrono::{DateTime, Utc};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedPost {
    pub guid: String,
    pub title: String,
    pub url: String,
    pub published_at: DateTime<Utc>,
    pub kind: Option<String>,
    pub products: Vec<String>,
    /// Already passed through `sanitize::sanitize_post_html`.
    pub body_html: String,
}
