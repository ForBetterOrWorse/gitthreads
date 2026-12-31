//! Reading a notification's subject: GraphQL fetch for issues, pull requests, discussions, and
//! commits, REST for releases and CI runs, normalization into the `Conversation` DTO, HTML
//! sanitizing, and the SQLite cache. Other subject types return `kind: none`.

pub mod checks;
pub mod ci_run;
pub mod delete_branch;
pub mod details;
pub mod fetch;
pub mod normalize;
pub mod revisions;
pub mod sanitize;
