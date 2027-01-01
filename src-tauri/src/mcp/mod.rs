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

    use crate::source_files::rust_files;

    const ALLOWED_CRATE_MODULES: [&str; 5] = ["config", "db", "dto", "links", "storage"];
    const FORBIDDEN_CRATES: [&str; 3] = ["keyring", "reqwest", "tauri"];

    /// The code a build ships, without the file's test module.
    fn shipped(source: &str) -> &str {
        source.split("#[cfg(test)]").next().unwrap()
    }

    /// `--mcp` runs the same binary as the app, so the operating system lets it open the stored
    /// credential like the app can. What keeps the token from an agent is that this module never
    /// reaches the code that reads it or talks to GitHub.
    ///
    /// A `crate` path anywhere, and a `super` path in `mod.rs`, names a crate module. A `super`
    /// path in a child file names a sibling, or the crate again when it climbs twice. A path that
    /// opens a group names several modules at once, so it is refused.
    #[test]
    fn should_reach_only_modules_without_credential_or_network_code() {
        let path = Regex::new(r"\b(crate|super)\s*::\s*(\w+|\{|\*)").unwrap();
        let files = rust_files("mcp");
        let siblings: Vec<&str> = files
            .iter()
            .filter_map(|(file, _)| file.strip_prefix("mcp/")?.strip_suffix(".rs"))
            .collect();
        for (file, source) in &files {
            for found in path.captures_iter(shipped(source)) {
                let names_crate_module = &found[1] == "crate" || file == "mcp/mod.rs";
                let allowed = ALLOWED_CRATE_MODULES.contains(&&found[2])
                    || (!names_crate_module && siblings.contains(&&found[2]));
                assert!(
                    allowed,
                    "{file} uses {}. MCP mode may use only {ALLOWED_CRATE_MODULES:?}, each in its own `use`",
                    &found[0]
                );
            }
            for name in FORBIDDEN_CRATES {
                assert!(
                    !shipped(source).contains(&format!("{name}::")),
                    "{file} uses {name}"
                );
            }
        }
    }

    /// The connection is what makes MCP mode read-only, so its code may not open one that writes.
    #[test]
    fn should_open_the_database_only_for_reading() {
        let writable =
            Regex::new(r"\bdb\s*::\s*(open\b|open_in_memory\b|\*|\{[^;]*\bopen(_in_memory)?\b)|\bConnection\s*::\s*open")
                .unwrap();
        for (file, source) in rust_files("mcp") {
            if let Some(found) = writable.find(shipped(&source)) {
                panic!("{file} uses {}. Use db::open_read_only", found.as_str());
            }
        }
    }
}
