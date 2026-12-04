//! Reading issues and pull requests: GraphQL fetch, normalization into the `Conversation` DTO,
//! HTML sanitizing, and the SQLite cache. Types other than Issue and PullRequest return
//! `kind: none` until the dispatch in `fetch` handles them.

pub mod ci_run;
pub mod delete_branch;
pub mod fetch;
pub mod normalize;
pub mod sanitize;
