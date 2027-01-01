const APP_COMMANDS: &[&str] = &[
    "get_launch_state",
    "get_session",
    "validate_token",
    "sign_in",
    "sign_out",
    "erase_account_data",
    "start_device_sign_in",
    "cancel_device_sign_in",
    "record_webview_error",
    "record_height_crossing",
    "get_diagnostic_log",
    "get_news",
    "get_news_post_body",
    "set_news_read",
    "set_news_bookmarked",
    "mark_news_seen",
    "mark_news_done",
    "refresh_news",
    "get_github_status",
    "refresh_github_status",
    "get_inbox",
    "search_threads",
    "list_done_threads",
    "refresh_inbox",
    "check_now",
    "set_your_prs_shown",
    "mark_read",
    "mark_unread",
    "mark_done",
    "unsubscribe",
    "subscribe",
    "set_bookmarked",
    "set_reminder",
    "remove_reminder",
    "mark_reminder_seen",
    "set_attention_read",
    "clear_attention",
    "queued_action_count",
    "send_queued_actions",
    "get_cached_conversation",
    "fetch_conversation",
    "fetch_pr_checks",
    "fetch_thread_details",
    "fetch_comment_revisions",
    "delete_branch",
    "delete_merged_branches",
    "open_link",
    "open_on_github",
    "copy_link",
    "copy_github_link",
    "show_link_menu",
    "get_alert_rules",
    "set_alert_rules",
    "get_read_project_changes",
    "set_read_project_changes",
    "get_auto_done_rules",
    "save_auto_done_rule",
    "set_auto_done_rule_enabled",
    "delete_auto_done_rule",
    "get_auto_done_choices",
    "count_auto_done_matches",
    "check_auto_done_overlaps",
    "look_up_bot",
    "export_data",
    "import_data",
    "first_screen_rendered",
    "replace_webview",
    "get_saved_view",
    "set_window_hidden",
    "set_zoom",
    "quit_app",
    "get_app_update",
    "download_app_update",
    "restart_to_update",
];

const CAPABILITY_FILE: &str = "capabilities/default.json";
const HANDLER_FILE: &str = "src/lib.rs";

/// The commands passed to `generate_handler!`, by their last path segment.
fn registered_handlers() -> Vec<String> {
    println!("cargo:rerun-if-changed={HANDLER_FILE}");
    let source = std::fs::read_to_string(HANDLER_FILE).expect("failed to read the handler file");
    let (_, after) = source
        .split_once("generate_handler![")
        .expect("no generate_handler! in the handler file");
    let (list, _) = after
        .split_once(']')
        .expect("unterminated generate_handler! in the handler file");
    list.split(',')
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(|path| path.rsplit("::").next().unwrap_or(path).to_owned())
        .collect()
}

/// A registered command missing from the app manifest is rejected at runtime with no visible error, so fail the build instead.
fn assert_handlers_listed() {
    let handlers = registered_handlers();
    let unlisted: Vec<&str> = handlers
        .iter()
        .map(String::as_str)
        .filter(|handler| !APP_COMMANDS.contains(handler))
        .collect();
    let stale: Vec<&str> = APP_COMMANDS
        .iter()
        .copied()
        .filter(|command| !handlers.iter().any(|handler| handler == command))
        .collect();
    if !unlisted.is_empty() || !stale.is_empty() {
        panic!(
            "APP_COMMANDS and generate_handler! disagree. Missing from APP_COMMANDS: [{}]. Not registered: [{}]",
            unlisted.join(", "),
            stale.join(", ")
        );
    }
}

/// A command missing from the capability is rejected at runtime with no visible error, so fail the build instead.
fn assert_commands_allowed() {
    println!("cargo:rerun-if-changed={CAPABILITY_FILE}");
    let capability =
        std::fs::read_to_string(CAPABILITY_FILE).expect("failed to read the capability file");
    let missing: Vec<String> = APP_COMMANDS
        .iter()
        .map(|command| format!("\"allow-{}\"", command.replace('_', "-")))
        .filter(|permission| !capability.contains(permission.as_str()))
        .collect();
    if !missing.is_empty() {
        panic!("{CAPABILITY_FILE} is missing {}", missing.join(", "));
    }
}

fn main() {
    assert_handlers_listed();
    assert_commands_allowed();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
