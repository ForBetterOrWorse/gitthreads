// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // Branches before any Tauri code: no window, plugin, poller, or dock icon in MCP mode.
    if std::env::args().skip(1).any(|arg| arg == "--mcp") {
        return gitthreads_lib::mcp::run();
    }
    gitthreads_lib::run();
    ExitCode::SUCCESS
}
