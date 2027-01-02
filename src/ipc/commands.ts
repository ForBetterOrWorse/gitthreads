import { invoke } from '@tauri-apps/api/core';
import type { ActionOutcome } from './bindings/ActionOutcome';
import type { AlertRule } from './bindings/AlertRule';
import type { AppUpdate } from './bindings/AppUpdate';
import type { AttentionCategory } from './bindings/AttentionCategory';
import type { AutoDoneFilter } from './bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from './bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterConditions } from './bindings/AutoDoneFilterConditions';
import type { AutoDoneFilterSave } from './bindings/AutoDoneFilterSave';
import type { BackupError } from './bindings/BackupError';
import type { BackupPreferences } from './bindings/BackupPreferences';
import type { BotLookup } from './bindings/BotLookup';
import type { GithubStatusCheck } from './bindings/GithubStatusCheck';
import type { News } from './bindings/News';
import type { CommentRevisions } from './bindings/CommentRevisions';
import type { Conversation } from './bindings/Conversation';
import type { ConversationAnswer } from './bindings/ConversationAnswer';
import type { ConversationError } from './bindings/ConversationError';
import type { DeleteBranchError } from './bindings/DeleteBranchError';
import type { DeleteBranchFailure } from './bindings/DeleteBranchFailure';
import type { DeleteBranchesSummary } from './bindings/DeleteBranchesSummary';
import type { DeviceCode } from './bindings/DeviceCode';
import type { DeviceSignInFailure } from './bindings/DeviceSignInFailure';
import type { ExportError } from './bindings/ExportError';
import type { ExportResult } from './bindings/ExportResult';
import type { ImportOutcome } from './bindings/ImportOutcome';
import type { Inbox } from './bindings/Inbox';
import type { LaunchState } from './bindings/LaunchState';
import type { LinkMenuChoice } from './bindings/LinkMenuChoice';
import type { LinkTarget } from './bindings/LinkTarget';
import type { PullRequestChecks } from './bindings/PullRequestChecks';
import type { ReadProjectChangesSettings } from './bindings/ReadProjectChangesSettings';
import type { SearchLevel } from './bindings/SearchLevel';
import type { SendQueuedResult } from './bindings/SendQueuedResult';
import type { Session } from './bindings/Session';
import type { SignInError } from './bindings/SignInError';
import type { SignOutError } from './bindings/SignOutError';
import type { ThreadDetails } from './bindings/ThreadDetails';
import type { Thread } from './bindings/Thread';
import type { ThreadSearch } from './bindings/ThreadSearch';
import type { TokenCheck } from './bindings/TokenCheck';
import type { WebviewErrorReport } from './bindings/WebviewErrorReport';

export type CommandTable = {
  get_launch_state: { args: undefined; result: LaunchState };
  get_saved_view: { args: undefined; result: string | null };
  replace_webview: { args: { view: string }; result: void };
  get_session: { args: undefined; result: Session };
  validate_token: { args: { token: string }; result: TokenCheck };
  sign_in: { args: { token: string }; result: Session };
  sign_out: { args: undefined; result: void };
  erase_account_data: { args: undefined; result: void };
  start_device_sign_in: { args: undefined; result: DeviceCode };
  cancel_device_sign_in: { args: undefined; result: void };
  record_webview_error: { args: { report: WebviewErrorReport }; result: void };
  record_height_crossing: { args: undefined; result: void };
  get_diagnostic_log: { args: undefined; result: string };
  get_news: { args: undefined; result: News };
  get_news_post_body: { args: { guid: string }; result: string };
  set_news_read: { args: { guids: string[]; read: boolean }; result: void };
  set_news_bookmarked: { args: { guids: string[]; bookmarked: boolean }; result: void };
  mark_news_seen: { args: undefined; result: void };
  mark_news_done: { args: { guids: string[] }; result: void };
  refresh_news: { args: undefined; result: void };
  get_github_status: { args: undefined; result: GithubStatusCheck | null };
  refresh_github_status: { args: undefined; result: void };
  get_inbox: { args: undefined; result: Inbox };
  search_threads: { args: { query: string; level: SearchLevel | null }; result: ThreadSearch };
  list_done_threads: { args: undefined; result: Thread[] };
  refresh_inbox: { args: undefined; result: void };
  check_now: { args: undefined; result: void };
  mark_read: { args: { ids: string[] }; result: ActionOutcome };
  mark_unread: { args: { ids: string[] }; result: ActionOutcome };
  mark_done: { args: { ids: string[] }; result: ActionOutcome };
  unsubscribe: { args: { ids: string[] }; result: ActionOutcome };
  subscribe: { args: { ids: string[] }; result: ActionOutcome };
  set_bookmarked: { args: { ids: string[]; bookmarked: boolean }; result: ActionOutcome };
  set_reminder: { args: { ids: string[]; dueAt: string }; result: ActionOutcome };
  remove_reminder: { args: { ids: string[] }; result: ActionOutcome };
  mark_reminder_seen: { args: { ids: string[] }; result: ActionOutcome };
  set_attention_read: { args: { threadId: string; category: AttentionCategory; read: boolean; eventIds: string[] }; result: ActionOutcome };
  clear_attention: { args: { threadId: string; category: AttentionCategory; eventIds: string[] }; result: ActionOutcome };
  queued_action_count: { args: undefined; result: number };
  send_queued_actions: { args: { timeoutMs: number }; result: SendQueuedResult };
  get_cached_conversation: { args: { threadId: string }; result: Conversation | null };
  fetch_conversation: { args: { threadId: string; heldUpdatedAt: string | null; imageExpired: boolean }; result: ConversationAnswer };
  fetch_pr_checks: { args: { threadId: string }; result: PullRequestChecks };
  fetch_thread_details: { args: { threadId: string }; result: ThreadDetails };
  fetch_comment_revisions: { args: { threadId: string; commentId: string }; result: CommentRevisions };
  delete_branch: { args: { threadId: string }; result: void };
  delete_merged_branches: { args: { threadIds: string[] }; result: DeleteBranchesSummary };
  open_link: { args: { url: string }; result: void };
  open_on_github: { args: { threadId: string; target: LinkTarget }; result: void };
  copy_link: { args: { url: string }; result: void };
  copy_github_link: { args: { threadId: string; target: LinkTarget }; result: void };
  show_link_menu: { args: undefined; result: LinkMenuChoice | null };
  get_alert_rules: { args: undefined; result: AlertRule[] };
  set_alert_rules: { args: { rules: AlertRule[] }; result: void };
  get_auto_done_rules: { args: undefined; result: AutoDoneFilter[] };
  save_auto_done_rule: { args: { id: number | null; conditions: AutoDoneFilterConditions }; result: AutoDoneFilterSave };
  set_auto_done_rule_enabled: { args: { id: number; enabled: boolean }; result: void };
  delete_auto_done_rule: { args: { id: number }; result: void };
  get_auto_done_choices: { args: undefined; result: AutoDoneFilterChoices };
  count_auto_done_matches: { args: { conditions: AutoDoneFilterConditions }; result: number };
  check_auto_done_overlaps: { args: { id: number | null; conditions: AutoDoneFilterConditions }; result: number[] };
  get_read_project_changes: { args: undefined; result: ReadProjectChangesSettings };
  set_read_project_changes: { args: { enabled: boolean }; result: DeviceCode | null };
  look_up_bot: { args: { login: string }; result: BotLookup };
  export_data: { args: { preferences: BackupPreferences }; result: ExportResult };
  import_data: { args: undefined; result: ImportOutcome };
  first_screen_rendered: { args: undefined; result: void };
  set_window_hidden: { args: { hidden: boolean }; result: void };
  set_your_prs_shown: { args: { shown: boolean }; result: void };
  set_zoom: { args: { percent: number }; result: void };
  quit_app: { args: undefined; result: void };
  get_app_update: { args: undefined; result: AppUpdate };
  download_app_update: { args: undefined; result: AppUpdate };
  restart_to_update: { args: undefined; result: void };
};

export type CommandName = keyof CommandTable;

/** Calls a Tauri command with its argument and result types from `CommandTable`, so a wrapper that sends a wrong argument key or expects the wrong result fails the type check. */
function call<K extends CommandName>(name: K, ...args: CommandTable[K]['args'] extends undefined ? [] : [CommandTable[K]['args']]): Promise<CommandTable[K]['result']> {
  return invoke<CommandTable[K]['result']>(name, args[0]);
}

// A record, so adding a kind to `SignInError` fails the type check until it is listed here.
const SIGN_IN_ERROR_KIND_RECORD: Record<SignInError['kind'], true> = {
  invalid: true,
  notClassic: true,
  sameToken: true,
  missingScopes: true,
  extraScopes: true,
  offline: true,
  rateLimited: true,
  serverError: true,
  storage: true,
  otherAccount: true,
};
const SIGN_IN_ERROR_KINDS: ReadonlySet<string> = new Set(Object.keys(SIGN_IN_ERROR_KIND_RECORD));

/** Commands that fail with a `SignInError` reject with that value as is. Use this guard in a `catch`. */
export function isSignInError(value: unknown): value is SignInError {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && SIGN_IN_ERROR_KINDS.has(value.kind);
}

const SIGN_OUT_ERROR_KINDS: ReadonlySet<string> = new Set(['credentialAccess', 'other']);

/** `signOut` and `eraseAccountData` reject with a `SignOutError`. Use this guard in a `catch`. */
export function isSignOutError(value: unknown): value is SignOutError {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && SIGN_OUT_ERROR_KINDS.has(value.kind);
}

// A record, so adding a kind to `DeviceSignInFailure` fails the type check until it is listed here.
const DEVICE_SIGN_IN_FAILURE_KIND_RECORD: Record<DeviceSignInFailure['kind'], true> = {
  denied: true,
  expired: true,
  disabled: true,
  offline: true,
  rateLimited: true,
  serverError: true,
  storage: true,
  otherAccount: true,
  scopeMismatch: true,
  other: true,
};
const DEVICE_SIGN_IN_FAILURE_KINDS: ReadonlySet<string> = new Set(Object.keys(DEVICE_SIGN_IN_FAILURE_KIND_RECORD));

/** `startDeviceSignIn` rejects with a `DeviceSignInFailure`. Use this guard in a `catch`. */
export function isDeviceSignInFailure(value: unknown): value is DeviceSignInFailure {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && DEVICE_SIGN_IN_FAILURE_KINDS.has(value.kind);
}

// A record keyed by the generated union, so a kind added in Rust fails to compile here until it is listed.
const CONVERSATION_ERROR_KIND_TABLE: Record<ConversationError['kind'], true> = {
  offline: true,
  notFound: true,
  forbidden: true,
  rateLimited: true,
  restricted: true,
  gone: true,
  sessionEnded: true,
  serverError: true,
  signInUnreadable: true,
  other: true,
};
const CONVERSATION_ERROR_KINDS: ReadonlySet<string> = new Set(Object.keys(CONVERSATION_ERROR_KIND_TABLE));

/** `fetchConversation` rejects with a `ConversationError`. Use this guard in a `catch`. */
export function isConversationError(value: unknown): value is ConversationError {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && CONVERSATION_ERROR_KINDS.has(value.kind);
}

/** `deleteBranch` rejects with a `DeleteBranchError`. Use this guard in a `catch`. */
export function isDeleteBranchError(value: unknown): value is DeleteBranchError {
  return typeof value === 'object' && value !== null && 'pullRequestUrl' in value && typeof value.pullRequestUrl === 'string' && 'failure' in value && isDeleteBranchFailure(value.failure);
}

function isDeleteBranchFailure(value: unknown): value is DeleteBranchFailure {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false;
  }
  switch (value.kind) {
    case 'refused':
      return 'reason' in value && typeof value.reason === 'object' && value.reason !== null && 'kind' in value.reason && typeof value.reason.kind === 'string';
    case 'request':
      return 'error' in value && isConversationError(value.error);
    default:
      return false;
  }
}

const EXPORT_ERROR_KINDS: ReadonlySet<string> = new Set(['diskFull', 'noAccess', 'other']);

/** `exportData` rejects with an `ExportError`. Use this guard in a `catch`. */
export function isExportError(value: unknown): value is ExportError {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && EXPORT_ERROR_KINDS.has(value.kind);
}

const BACKUP_ERROR_KINDS: ReadonlySet<string> = new Set(['notABackup', 'tooNew', 'tooOld', 'damaged', 'otherAccount', 'other']);

/** `importData` rejects with a `BackupError`. Use this guard in a `catch`. */
export function isBackupError(value: unknown): value is BackupError {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string' && BACKUP_ERROR_KINDS.has(value.kind);
}

export function getLaunchState(): Promise<LaunchState> {
  return call('get_launch_state');
}

export function getSession(): Promise<Session> {
  return call('get_session');
}

/** Rejects with a `SignInError`. */
export function validateToken(token: string): Promise<TokenCheck> {
  return call('validate_token', { token });
}

/** Rejects with a `SignInError`. */
export function signIn(token: string): Promise<Session> {
  return call('sign_in', { token });
}

/** Keeps all local data. Rejects with a `SignOutError`. */
export function signOut(): Promise<void> {
  return call('sign_out');
}

/**
 * Erases the signed-in account's saved sign-in, inbox, and settings on this computer, then signs
 * out. Rejects with a `SignOutError`.
 */
export function eraseAccountData(): Promise<void> {
  return call('erase_account_data');
}

/**
 * Starts the device flow and resolves with the code to show. Opens nothing. Polling continues in Rust
 * and ends with `session-changed` or `device-sign-in-failed`. Rejects with a
 * `DeviceSignInFailure`.
 */
export function startDeviceSignIn(): Promise<DeviceCode> {
  return call('start_device_sign_in');
}

/** Stops polling. Emits nothing. */
export function cancelDeviceSignIn(): Promise<void> {
  return call('cancel_device_sign_in');
}

export function recordWebviewError(report: WebviewErrorReport): Promise<void> {
  return call('record_webview_error', { report });
}

export function getDiagnosticLog(): Promise<string> {
  return call('get_diagnostic_log');
}

/** Rejects with the error message string. */
export function getNews(): Promise<News> {
  return call('get_news');
}

/** Resolves with an empty string when the post no longer exists. Rejects with the error message string. */
export function getNewsPostBody(guid: string): Promise<string> {
  return call('get_news_post_body', { guid });
}

/** Rejects with the error message string. */
export function setNewsRead(guids: string[], read: boolean): Promise<void> {
  return call('set_news_read', { guids, read });
}

/** Rejects with the error message string. */
export function setNewsBookmarked(guids: string[], bookmarked: boolean): Promise<void> {
  return call('set_news_bookmarked', { guids, bookmarked });
}

/** Rejects with the error message string. */
export function markNewsSeen(): Promise<void> {
  return call('mark_news_seen');
}

/** Rejects with the error message string. */
export function markNewsDone(guids: string[]): Promise<void> {
  return call('mark_news_done', { guids });
}

/** Starts a news check now instead of at the next scheduled time. */
export function refreshNews(): Promise<void> {
  return call('refresh_news');
}

/** The last check of GitHub's status page. Empty before the first check and when signed out. */
export function getGithubStatus(): Promise<GithubStatusCheck | null> {
  return call('get_github_status');
}

/** Checks GitHub's status now, unless the last check started less than a minute ago. */
export function refreshGithubStatus(): Promise<void> {
  return call('refresh_github_status');
}

/** Rejects with the error message string. */
export function getInbox(): Promise<Inbox> {
  return call('get_inbox');
}

/**
 * Searches every stored thread, Done ones included, inside `level` if given, and suggests owners and repositories to search inside.
 * Reads SQLite only. Rejects with the error message string.
 */
export function searchThreads(query: string, level: SearchLevel | null): Promise<ThreadSearch> {
  return call('search_threads', { query, level });
}

/** Every Done thread, newest activity first. Reads SQLite only. Rejects with the error message string. */
export function listDoneThreads(): Promise<Thread[]> {
  return call('list_done_threads');
}

export function refreshInbox(): Promise<void> {
  return call('refresh_inbox');
}

export function checkNow(): Promise<void> {
  return call('check_now');
}

/** Rejects with the error message string. */
export function openLink(url: string): Promise<void> {
  return call('open_link', { url });
}

/** Puts the link on the clipboard. Rejects with the error message string. */
export function copyLink(url: string): Promise<void> {
  return call('copy_link', { url });
}

/**
 * Each triage wrapper resolves with the rows of the ids it was given as they list now, with queued changes applied;
 * the key of a row that no longer lists is in `removedRowKeys`, or the given id when its thread is no longer stored. It rejects with the error message string, for example when signed out.
 */
export function markRead(ids: string[]): Promise<ActionOutcome> {
  return call('mark_read', { ids });
}

export function markUnread(ids: string[]): Promise<ActionOutcome> {
  return call('mark_unread', { ids });
}

export function markDone(ids: string[]): Promise<ActionOutcome> {
  return call('mark_done', { ids });
}

export function unsubscribe(ids: string[]): Promise<ActionOutcome> {
  return call('unsubscribe', { ids });
}

export function subscribe(ids: string[]): Promise<ActionOutcome> {
  return call('subscribe', { ids });
}

/** Local only: sets `read` on the listed attention events of one category of a thread. Other events keep their state. */
export function setAttentionRead(threadId: string, category: AttentionCategory, read: boolean, eventIds: string[]): Promise<ActionOutcome> {
  return call('set_attention_read', { threadId, category, read, eventIds });
}

/** Local only: clears the listed attention events of one category of a thread. The thread stays in its home list. */
export function clearAttention(threadId: string, category: AttentionCategory, eventIds: string[]): Promise<ActionOutcome> {
  return call('clear_attention', { threadId, category, eventIds });
}

/** How many triage actions wait in the queue for GitHub. */
export function queuedActionCount(): Promise<number> {
  return call('queued_action_count');
}

/** Sends every queued action now. Resolves when the queue is empty, sending stops (offline, signed-in state rejected, rate limit), or `timeoutMs` passes, with how many are left. */
export function sendQueuedActions(timeoutMs: number): Promise<SendQueuedResult> {
  return call('send_queued_actions', { timeoutMs });
}

export function setBookmarked(ids: string[], bookmarked: boolean): Promise<ActionOutcome> {
  return call('set_bookmarked', { ids, bookmarked });
}

/** `dueAt` is RFC 3339, in the future, and at most 3 months ahead. Rejects with the error message string. */
export function setReminder(ids: string[], dueAt: string): Promise<ActionOutcome> {
  return call('set_reminder', { ids, dueAt });
}

export function removeReminder(ids: string[]): Promise<ActionOutcome> {
  return call('remove_reminder', { ids });
}

export function markReminderSeen(ids: string[]): Promise<ActionOutcome> {
  return call('mark_reminder_seen', { ids });
}

/** Rejects with the error message string. */
export function openOnGithub(threadId: string, target: LinkTarget): Promise<void> {
  return call('open_on_github', { threadId, target });
}

/** Puts the link `openOnGithub` opens on the clipboard. Rejects with the error message string. */
export function copyGithubLink(threadId: string, target: LinkTarget): Promise<void> {
  return call('copy_github_link', { threadId, target });
}

/** Shows the system menu for a link at the pointer. Resolves with the choice, or with `null` for a dismissed menu, which is known only once another one opens. */
export function showLinkMenu(): Promise<LinkMenuChoice | null> {
  return call('show_link_menu');
}

/** Reads SQLite only. Resolves `null` when nothing is stored. Rejects with the error message string. */
export function getCachedConversation(threadId: string): Promise<Conversation | null> {
  return call('get_cached_conversation', { threadId });
}

/**
 * Asks GitHub only when the cache is older than the thread, or when `imageExpired` says an uploaded image failed to load
 * and the cached copy is old enough for its link to have expired. `heldUpdatedAt` is the `fetchedForUpdatedAt` of the copy the
 * caller holds, or `null` when it holds none. The answer is `unchanged` only when that copy is the current one.
 * Rejects with a `ConversationError`.
 */
export function fetchConversation(threadId: string, heldUpdatedAt: string | null, imageExpired: boolean): Promise<ConversationAnswer> {
  return call('fetch_conversation', { threadId, heldUpdatedAt, imageExpired });
}

/** Asks GitHub on every call and stores nothing. Rejects with a `ConversationError`. */
export function fetchPrChecks(threadId: string): Promise<PullRequestChecks> {
  return call('fetch_pr_checks', { threadId });
}

/** Asks GitHub on every call and stores nothing. Rejects with a `ConversationError`. */
export function fetchThreadDetails(threadId: string): Promise<ThreadDetails> {
  return call('fetch_thread_details', { threadId });
}

/** The past versions of a comment, by the `commentId` of its last edit. Asks GitHub on every call and stores nothing. Rejects with a `ConversationError`. */
export function fetchCommentRevisions(threadId: string, commentId: string): Promise<CommentRevisions> {
  return call('fetch_comment_revisions', { threadId, commentId });
}

/** Deletes a merged pull request's head branch after Rust re-checks it. Rejects with a `DeleteBranchError`. */
export function deleteBranch(threadId: string): Promise<void> {
  return call('delete_branch', { threadId });
}

/** Deletes the head branches of many merged pull requests, one at a time, each re-checked by Rust. Never rejects for one pull request: every id lands in the summary, and an error that would fail every further request (offline, a rate limit, a rejected token) ends the run with `stopped` set and the rest in `notTried`. */
export function deleteMergedBranches(threadIds: string[]): Promise<DeleteBranchesSummary> {
  return call('delete_merged_branches', { threadIds });
}

/** Every group and category rule with its default applied, then every stored owner and repo rule. An owner or repo with no rule is On. Rejects with the error message string. */
export function getAlertRules(): Promise<AlertRule[]> {
  return call('get_alert_rules');
}

/** Saves the rules one switch press changes, all or none. The next sync tick uses them. Rejects with the error message string. */
export function setAlertRules(rules: AlertRule[]): Promise<void> {
  return call('set_alert_rules', { rules });
}

/** Every Auto-done rule, oldest first. Rejects with the error message string. */
export function getAutoDoneRules(): Promise<AutoDoneFilter[]> {
  return call('get_auto_done_rules');
}

/** Adds a rule when `id` is `null`, and otherwise replaces that rule's conditions. Rejects with the error message string. */
export function saveAutoDoneRule(id: number | null, conditions: AutoDoneFilterConditions): Promise<AutoDoneFilterSave> {
  return call('save_auto_done_rule', { id, conditions });
}

/** Turning a rule on makes it act only on activity from now on. Rejects with the error message string. */
export function setAutoDoneRuleEnabled(id: number, enabled: boolean): Promise<void> {
  return call('set_auto_done_rule_enabled', { id, enabled });
}

/** Rejects with the error message string. */
export function deleteAutoDoneRule(id: number): Promise<void> {
  return call('delete_auto_done_rule', { id });
}

/** The labels, repositories, and authors of the stored threads. Rejects with the error message string. */
export function getAutoDoneChoices(): Promise<AutoDoneFilterChoices> {
  return call('get_auto_done_choices');
}

/** How many inbox rows the conditions match now. Rejects with the error message string. */
export function countAutoDoneMatches(conditions: AutoDoneFilterConditions): Promise<number> {
  return call('count_auto_done_matches', { conditions });
}

/** The ids of the other rules that are on and to warn about beside a draft of the rule `id`, or of a new rule when it is `null`. Rejects with the error message string. */
export function checkAutoDoneOverlaps(id: number | null, conditions: AutoDoneFilterConditions): Promise<number[]> {
  return call('check_auto_done_overlaps', { id, conditions });
}

/** The Read project changes setting and the project scope of the current credential. Rejects with the error message string. */
export function getReadProjectChanges(): Promise<ReadProjectChangesSettings> {
  return call('get_read_project_changes');
}

/**
 * Turning off always succeeds. Turning on with browser sign-in starts a device flow and resolves
 * with its code; the setting turns on when GitHub grants the scope, and `device-sign-in-failed`
 * reports a failed flow. With token sign-in it rereads the token's scopes and resolves with
 * `null`; read the setting again to see whether it turned on. Rejects with a `SignInError`.
 */
export function setReadProjectChanges(enabled: boolean): Promise<DeviceCode | null> {
  return call('set_read_project_changes', { enabled });
}

/** Asks GitHub whether the login is a bot account. Never retries. `unavailable` covers every failure to ask. Rejects with the error message string only for an invalid login. */
export function lookUpBot(login: string): Promise<BotLookup> {
  return call('look_up_bot', { login });
}

/** Opens the save dialog from Rust and writes the active account's backup with the given preferences. Resolves `cancelled` when the dialog is dismissed. Rejects with an `ExportError`. */
export function exportData(preferences: BackupPreferences): Promise<ExportResult> {
  return call('export_data', { preferences });
}

/** Opens the file dialog from Rust and merges the chosen backup. Resolves `cancelled` when the dialog is dismissed, else the summary whose preferences the caller applies. Rejects with a `BackupError`. */
export function importData(): Promise<ImportOutcome> {
  return call('import_data');
}

/** Counts a change of height that WebKit handles badly (see `ScrollContent`), for the diagnostic log. */
export function recordHeightCrossing(): Promise<void> {
  return call('record_height_crossing');
}

/** Tells Rust that this page's first screen has rendered, so it can show the page. A new page stays out of sight until then. */
export function firstScreenRendered(): Promise<void> {
  return call('first_screen_rendered');
}

/** The view a page that replaces another has to show, or `null` in any other page. Answers only before `firstScreenRendered`. */
export function getSavedView(): Promise<string | null> {
  return call('get_saved_view');
}

/** Replaces this page with a new one in the same account, which reads `view` with `getSavedView`. Rust only passes it on. */
export function replaceWebview(view: string): Promise<void> {
  return call('replace_webview', { view });
}

/** Tells Rust whether anyone can see the window, so background checks nobody would see can wait. */
export function setWindowHidden(hidden: boolean): Promise<void> {
  return call('set_window_hidden', { hidden });
}

export function setYourPrsShown(shown: boolean): Promise<void> {
  return call('set_your_prs_shown', { shown });
}

/** Zooms this page, and keeps the window large enough for the layout at that zoom. */
export function setZoom(percent: number): Promise<void> {
  return call('set_zoom', { percent });
}

/** Quits the app. Changes still waiting to reach GitHub stay queued and go out at the next launch. */
export function quitApp(): Promise<void> {
  return call('quit_app');
}

/** The running version, and the downloaded version waiting to install, if any. */
export function getAppUpdate(): Promise<AppUpdate> {
  return call('get_app_update');
}

/**
 * Downloads the newest version now, or waits for the download a background check started. Resolves once a version is
 * ready. Rejects with an `AppUpdateError`.
 */
export function downloadAppUpdate(): Promise<AppUpdate> {
  return call('download_app_update');
}

/** Installs the ready version. Rejects with an `AppUpdateError`. On success the app closes and reopens. */
export function restartToUpdate(): Promise<void> {
  return call('restart_to_update');
}
