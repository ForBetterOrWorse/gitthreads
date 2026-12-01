//! `gitthreads --mcp`: a read-only MCP server over stdio. It reads only the signed-in
//! account's SQLite file and imports only `config`, `db`, `dto`, `links`, and `storage`. Stdout carries MCP messages; logs go to stderr.

pub mod queries;
pub mod tools;

use std::process::ExitCode;

use rmcp::ServiceExt;
use rmcp::transport::stdio;

use crate::config::Config;
use tools::GitThreadsServer;

pub fn run() -> ExitCode {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("gitthreads --mcp: could not start the runtime: {error}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async {
        let server = GitThreadsServer::new(&Config::from_env());
        let service = match server.serve(stdio()).await {
            Ok(service) => service,
            Err(error) => {
                eprintln!("gitthreads --mcp: could not start the MCP session: {error}");
                return ExitCode::FAILURE;
            }
        };
        match service.waiting().await {
            Ok(_) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("gitthreads --mcp: the MCP session ended with an error: {error}");
                ExitCode::FAILURE
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use regex::Regex;

    /// `--mcp` runs the same binary as the app, so the operating system lets it open the stored
    /// credential like the app can. What keeps the token from an agent is that this module never
    /// reaches the code that reads it or talks to GitHub.
    const SOURCES: [(&str, &str); 3] = [
        ("mod.rs", include_str!("mod.rs")),
        ("queries.rs", include_str!("queries.rs")),
        ("tools.rs", include_str!("tools.rs")),
    ];
    const ALLOWED_CRATE_MODULES: [&str; 5] = ["config", "db", "dto", "links", "storage"];
    const SIBLINGS: [&str; 2] = ["queries", "tools"];
    const FORBIDDEN_CRATES: [&str; 3] = ["keyring", "reqwest", "tauri"];

    /// A `crate` path anywhere, and a `super` path in `mod.rs`, names a crate module. A `super`
    /// path in a child file names a sibling, or the crate again when it climbs twice.
    #[test]
    fn should_reach_only_modules_without_credential_or_network_code() {
        let path = Regex::new(r"\b(crate|super)::(\w+)").unwrap();
        for (file, source) in SOURCES {
            for found in path.captures_iter(source) {
                let names_crate_module = &found[1] == "crate" || file == "mod.rs";
                let allowed = ALLOWED_CRATE_MODULES.contains(&&found[2])
                    || (!names_crate_module && SIBLINGS.contains(&&found[2]));
                assert!(allowed, "{file} uses {}", &found[0]);
            }
            for name in FORBIDDEN_CRATES {
                assert!(!source.contains(&format!("{name}::")), "{file} uses {name}");
            }
        }
    }
}
