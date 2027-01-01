pub mod actions;
pub mod alerts;
pub mod app_update;
pub mod auth;
pub mod backup;
pub mod classify;
pub mod clipboard;
pub mod commands;
pub mod config;
pub mod conversation;
pub mod db;
pub mod diagnostics;
pub mod dto;
pub mod error;
pub mod github;
pub mod github_status;
mod link_menu;
pub mod links;
pub mod mcp;
pub mod news;
pub mod reminders;
mod screen_lock;
#[cfg(test)]
mod source_files;
pub mod state;
pub mod storage;
pub mod sync;
pub mod timestamp;
mod tray;
mod webview_replacement;
mod window;

use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};

use tauri::async_runtime::RwLock;
use tauri::{Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use dto::{RateLimitHold, SessionStatus, SyncStatus};

use auth::credentials::{CredentialStore, FileStore, KeychainStore};
use auth::refresh::Auth;
use auth::session::{Launch, ensure_data_dir};
use commands::session::SESSION_CHANGED_EVENT;
use config::Config;
use dto::Session;
use github::GitHubClient;
use github_status::fetch::StatusClient;
use news::fetch::FeedClient;
use state::AppState;
use sync::poller::{RATE_LIMIT_HOLD_EVENT, stored_status};

/// Emits `rate-limit-hold` each time the client's rate-limit hold is set or moves. A hold that ends
/// sends nothing, because the webview hides it once its time passes. The task ends when the client
/// is dropped.
fn forward_rate_limit_holds(app: &tauri::AppHandle, github: &GitHubClient) {
    let app = app.clone();
    let mut hold = github.subscribe_rate_limit_hold();
    tauri::async_runtime::spawn(async move {
        while hold.changed().await.is_ok() {
            let resume_at = *hold.borrow_and_update();
            if let Some(resume_at) = resume_at {
                let _ = app.emit(RATE_LIMIT_HOLD_EVENT, RateLimitHold::new(resume_at));
            }
        }
    });
}

fn build_state(
    app: &tauri::AppHandle,
    config: Config,
) -> Result<AppState, Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    ensure_data_dir(&data_dir)?;
    let credentials: Arc<dyn CredentialStore> = if config.mock_mode {
        Arc::new(FileStore::in_dir(&data_dir))
    } else {
        Arc::new(KeychainStore::new(&config.keychain_service))
    };
    let Launch {
        state: launch,
        db: conn,
        session,
    } = auth::session::launch(&config, &data_dir, credentials.as_ref())?;
    let github = GitHubClient::new(&config)?;
    let news_feeds = FeedClient::feeds(&config)?;
    let github_status_client = StatusClient::new(&config, &config.github_status_url)?;
    forward_rate_limit_holds(app, &github);
    let session = Arc::new(RwLock::new(session));
    let emitter = app.clone();
    let auth = Auth::new(
        &config,
        Arc::clone(&credentials),
        Arc::clone(&session),
        Arc::new(move |session: &Session| {
            let _ = emitter.emit(SESSION_CHANGED_EVENT, session);
        }),
    )?;
    let sync_status = conn
        .as_ref()
        .map_or_else(|| SyncStatus::idle(None, None), stored_status);
    Ok(AppState {
        launch,
        config,
        github,
        credentials,
        auth: Arc::new(auth),
        db: Arc::new(Mutex::new(conn)),
        data_dir,
        session,
        sync: Mutex::new(None),
        action_queue: Mutex::new(None),
        news_feeds,
        news: Mutex::new(None),
        news_check: Arc::new(Mutex::new(None)),
        reminders: Mutex::new(None),
        github_status_client,
        github_status: Mutex::new(None),
        github_status_check: Arc::new(Mutex::new(None)),
        github_status_refresh: Arc::new(tokio::sync::Notify::new()),
        window_visible: tokio::sync::watch::Sender::new(true),
        your_prs_shown: tokio::sync::watch::Sender::new(None),
        screen_locked: tokio::sync::watch::Sender::new(false),
        recently_done: Arc::new(actions::RecentlyDone::default()),
        sync_status: Arc::new(Mutex::new(sync_status)),
        device_flow: Mutex::new(None),
        next_device_flow_id: AtomicU64::new(1),
    })
}

/// Finishes erases a previous run left unfinished. Runs after the main window's first webview
/// exists, since WebKit's store calls crash the process before then. Launch never opens a marked
/// account, so no webview uses these stores.
fn finish_pending_erases(app: &tauri::AppHandle, state: &AppState) {
    let app = app.clone();
    let config = state.config.clone();
    let data_dir = state.data_dir.clone();
    let credentials = Arc::clone(&state.credentials);
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn(async move {
        // A sign-in into a marked folder finishes the same erase under this lock.
        let _session = session.write().await;
        let remove_store = |account_id| {
            let app = app.clone();
            let store = storage::webview_store_id(config.mock_mode, Some(account_id));
            async move { window::remove_store(&app, store).await }
        };
        // Each account's steps record themselves, so only a failure to list the folders is left.
        let listed = auth::session::finish_pending_erases(
            &config,
            &data_dir,
            credentials.as_ref(),
            remove_store,
        )
        .await;
        if listed.is_err() {
            diagnostics::record(diagnostics::DiagEvent::SessionErase {
                step: diagnostics::event::EraseStep::Folder,
                ok: false,
            });
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = Config::from_env();
    // First, so the logger exists before any other plugin or `setup` records an event.
    let builder = tauri::Builder::default().plugin(diagnostics::plugin(config.mock_mode));
    // The single-instance lock is keyed on the bundle identifier, which a release build and a
    // debug build share. Mock mode keeps its own accounts, sign-ins, webview stores, and window
    // state, so it skips the lock and runs next to an installed copy of the app.
    #[cfg(desktop)]
    let builder = if config.mock_mode {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window::show_main(app);
        }))
    };
    #[cfg(desktop)]
    let builder = builder
        .plugin(window::window_state_plugin(config.mock_mode))
        .plugin(tauri_plugin_updater::Builder::new().build());
    let builder = builder.plugin(window::navigation_guard_plugin());
    // Replaces Tauri's built-in handler, which only reloads, so the reload is done here. It runs
    // on a later turn of the event loop: called from this hook on the main thread, Tauri would
    // handle it at once, inside WebKit's callback.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        diagnostics::memory::record_webview_ended(diagnostics::event::WebviewEndReason::Unknown);
        let webview = webview.clone();
        tauri::async_runtime::spawn(async move {
            let _ = webview.reload();
        });
    });
    builder
        .manage(window::MainWindowState::default())
        .manage(webview_replacement::ReplacementSchedule::default())
        .manage(conversation::fetch::ConversationFetches::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .setup(|app| {
            diagnostics::record(diagnostics::DiagEvent::AppStarted {
                version: env!("CARGO_PKG_VERSION"),
                os: std::env::consts::OS,
                os_version: (&tauri_plugin_os::version()).into(),
                arch: std::env::consts::ARCH,
                mock: config.mock_mode,
            });
            diagnostics::install_panic_hook();
            app.manage(clipboard::Clipboard::open());
            app.manage(link_menu::LinkMenu::build(app.handle())?);
            // The marker goes down before anything else can fail, so a crash later in launch is
            // reported by the next run.
            let data_dir = app.path().app_data_dir()?;
            ensure_data_dir(&data_dir)?;
            app.manage(diagnostics::session::SessionMarker::begin(
                &data_dir,
                config.mock_mode,
            ));
            let state = build_state(app.handle(), config)?;
            let (signed_in, store) = {
                let session = state
                    .session
                    .try_read()
                    .expect("nothing else holds the session during setup");
                (
                    session.status == SessionStatus::SignedIn,
                    window::store_for(&session),
                )
            };
            window::open_main_window(app.handle(), store, state.config.mock_mode)?;
            // The app stays usable without a tray (the account menu quits, a second launch shows
            // the window), so a tray that fails to build, such as a Linux icon file that cannot be
            // written, does not stop the launch.
            if cfg!(not(target_os = "macos"))
                && let Err(error) = tray::build(app.handle())
            {
                diagnostics::record(diagnostics::DiagEvent::WindowFailed {
                    step: diagnostics::event::WindowStep::Tray,
                    kind: window::failure_kind(&error),
                });
            }
            finish_pending_erases(app.handle(), &state);
            screen_lock::start(app.handle(), state.screen_locked.clone());
            app_update::start(
                app.handle(),
                state.config.update_endpoint.clone(),
                state.window_visible.subscribe(),
                state.screen_locked.subscribe(),
            )?;
            app.notification().on_action({
                let app = app.handle().clone();
                move |performed| alerts::on_alert_action(&app, performed)
            })?;
            if signed_in {
                state.start_sync(app.handle());
            }
            app.manage(state);
            alerts::refresh_badge(app.handle());
            diagnostics::memory::start(app.handle());
            Ok(())
        })
        .on_window_event(window::on_window_event)
        .on_menu_event(link_menu::on_menu_event)
        .invoke_handler(tauri::generate_handler![
            commands::session::get_launch_state,
            commands::session::get_session,
            commands::session::validate_token,
            commands::session::sign_in,
            commands::session::sign_out,
            commands::session::erase_account_data,
            commands::device_sign_in::start_device_sign_in,
            commands::device_sign_in::cancel_device_sign_in,
            commands::diagnostics::record_webview_error,
            commands::diagnostics::record_height_crossing,
            commands::diagnostics::get_diagnostic_log,
            commands::github_status::get_github_status,
            commands::github_status::refresh_github_status,
            commands::news::get_news,
            commands::news::get_news_post_body,
            commands::news::set_news_read,
            commands::news::set_news_bookmarked,
            commands::news::mark_news_seen,
            commands::news::mark_news_done,
            commands::news::refresh_news,
            commands::inbox::get_inbox,
            commands::inbox::search_threads,
            commands::inbox::list_done_threads,
            commands::inbox::refresh_inbox,
            commands::inbox::check_now,
            commands::inbox::set_your_prs_shown,
            commands::inbox::mark_read,
            commands::inbox::mark_unread,
            commands::inbox::mark_done,
            commands::inbox::unsubscribe,
            commands::inbox::subscribe,
            commands::inbox::set_bookmarked,
            commands::inbox::set_reminder,
            commands::inbox::remove_reminder,
            commands::inbox::mark_reminder_seen,
            commands::inbox::set_attention_read,
            commands::inbox::clear_attention,
            commands::inbox::queued_action_count,
            commands::inbox::send_queued_actions,
            commands::conversation::get_cached_conversation,
            commands::conversation::fetch_conversation,
            commands::conversation::fetch_pr_checks,
            commands::conversation::fetch_thread_details,
            commands::conversation::fetch_comment_revisions,
            commands::conversation::delete_branch,
            commands::conversation::delete_merged_branches,
            commands::links::open_link,
            commands::links::open_on_github,
            commands::links::copy_link,
            commands::links::copy_github_link,
            commands::links::show_link_menu,
            commands::settings::get_alert_rules,
            commands::settings::set_alert_rules,
            commands::settings::get_read_project_changes,
            commands::settings::set_read_project_changes,
            commands::settings::get_auto_done_rules,
            commands::settings::save_auto_done_rule,
            commands::settings::set_auto_done_rule_enabled,
            commands::settings::delete_auto_done_rule,
            commands::settings::get_auto_done_choices,
            commands::settings::count_auto_done_matches,
            commands::settings::check_auto_done_overlaps,
            commands::settings::look_up_bot,
            commands::backup::export_data,
            commands::backup::import_data,
            commands::window::first_screen_rendered,
            commands::window::replace_webview,
            commands::window::get_saved_view,
            commands::window::set_window_hidden,
            commands::window::set_zoom,
            commands::window::quit_app,
            commands::app_update::get_app_update,
            commands::app_update::download_app_update,
            commands::app_update::restart_to_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            window::on_run_event(app, &event);
            if matches!(event, tauri::RunEvent::Exit) {
                diagnostics::record(diagnostics::DiagEvent::AppExit);
                if let Some(marker) = app.try_state::<diagnostics::session::SessionMarker>() {
                    marker.end();
                }
                if let Some(clipboard) = app.try_state::<clipboard::Clipboard>() {
                    clipboard.close();
                }
                // These come last because each can end the process: installing an update does on
                // Windows, and reopening the app does on macOS.
                app_update::install_on_exit(app);
                #[cfg(target_os = "macos")]
                app_update::reopen_in_front(app);
            }
        });
}
