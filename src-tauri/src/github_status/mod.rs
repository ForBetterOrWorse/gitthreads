//! GitHub's public status page (an Atlassian Statuspage site): fetching its summary and
//! parsing it into the state of the services GitThreads cares about. This client sends no
//! credentials.

pub mod check;
pub mod fetch;
pub mod parse;

pub use parse::{GithubStatus, Incident, IncidentStage, ParseError, Service, ServiceState, parse};
