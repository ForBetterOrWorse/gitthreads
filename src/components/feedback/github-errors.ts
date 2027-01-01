import { AlertIcon, CheckCircleIcon, InfoIcon } from '@primer/octicons-react';
import { platform } from '@tauri-apps/plugin-os';
import type { AuthMethod } from '../../ipc/bindings/AuthMethod';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { BranchRefusal } from '../../ipc/bindings/BranchRefusal';
import type { DeviceSignInFailure } from '../../ipc/bindings/DeviceSignInFailure';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import type { QueueFailing } from '../../ipc/bindings/QueueFailing';
import type { SignInError } from '../../ipc/bindings/SignInError';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import type { TriageKind } from '../../ipc/bindings/TriageKind';
import type { UnsentCause } from '../../ipc/bindings/UnsentCause';
import type { OfflineCause } from '../../hooks/use-offline-cause';
import { formatTime } from '../app-shell/format-time';
import type { Message } from './message';

export type ActionId = 'retry' | 'openOnGithub' | 'useToken';

/** One action at most: the one step that can help now, or `null` when the app is already handling it or nothing can. */
export type ErrorEntry = Omit<Message, 'action'> & {
  action: ActionId | null;
};

export type ErrorSubject = {
  /** What the failed request was about. It fills the title and phrases like "this conversation". */
  target: 'conversation' | 'pullRequest' | 'prChecks' | 'details' | 'revisions';
  /** The thread's subject type. It names the item in "This pull request may have been deleted". */
  itemType: SubjectType;
};

/** A GitHub error a message can describe. A session that ended and a thread that left the data get no message, so neither reaches here. */
export type DescribableError = Exclude<ConversationError, { kind: 'gone' | 'sessionEnded' }>;

export type ErrorContext = {
  authMethod: AuthMethod | null;
  /** The content is on screen, so the message is a warning banner above it rather than a stand-in for the content. */
  contentShown: boolean;
  /** The content on screen is a saved copy GitHub hasn't confirmed, so the message says it may be out of date. */
  savedCopy: boolean;
  /** When GitThreads will try again by itself, or null when it will not. */
  autoRetryAt: string | null;
  /** The tries are spent, so the message offers Open on GitHub. */
  retriesUsedUp: boolean;
  /** The token panel can be opened from here. */
  canUseToken: boolean;
  /** Errors that banners above this message already state, such as the app's rate limit banner or the pane's banner. */
  statedAbove: DescribableError[];
};

const TARGET_PHRASES: Record<ErrorSubject['target'], string> = {
  conversation: 'this conversation',
  pullRequest: 'this pull request',
  prChecks: 'PR checks',
  details: 'these details',
  revisions: 'the edit history',
};

const NOT_LOADED_TITLES: Record<ErrorSubject['target'], string> = {
  conversation: "This conversation isn't loaded yet.",
  pullRequest: "This pull request isn't loaded yet.",
  prChecks: "PR checks aren't loaded yet.",
  details: "These details aren't loaded yet.",
  revisions: "The edit history isn't loaded yet.",
};

function itemNoun(itemType: SubjectType): string {
  switch (itemType) {
    case 'PullRequest':
      return 'pull request';
    case 'Issue':
      return 'issue';
    case 'Discussion':
      return 'discussion';
    case 'Commit':
      return 'commit';
    case 'Release':
      return 'release';
    case 'CheckSuite':
    case 'WorkflowRun':
      return 'CI run';
    default:
      return 'item';
  }
}

function restrictedTitle(org: string | null): string {
  return `${org ?? 'This organization'} hasn't approved GitThreads.`;
}

const RESTRICTED_STEP = 'Ask an owner of the organization to approve it.';

/** A token's scopes are checked only at sign-in and a classic token's scopes can be edited on GitHub later, so a token user hears both causes. */
function forbiddenReason(authMethod: AuthMethod | null): string {
  const tokenStep = authMethod === 'pat' ? 'Check that your token can read this repository, or ask' : 'Ask';
  return `GitHub denied access. ${tokenStep} an owner of the repository or its organization for access.`;
}

const RATE_LIMIT_PROBLEM = "GitHub's rate limit was reached.";

type Retrying = { description: string; action: ActionId | null };

/** A rate limit and a server error are retried automatically until the tries are used up, so one of the two always holds. */
function retrying(context: ErrorContext, scheduled: (autoRetryAt: string) => string, usedUp: string): Retrying {
  if (context.retriesUsedUp) {
    return { description: usedUp, action: 'openOnGithub' };
  }
  if (context.autoRetryAt === null) {
    throw new Error('A rate limit or server error is either waiting for an automatic retry or used up.');
  }
  return { description: scheduled(context.autoRetryAt), action: null };
}

function rateLimitState(context: ErrorContext): Retrying {
  // Once the retries are used up, GitHub's reset time has passed, so the message says the app stopped rather than naming it.
  return retrying(context, (at) => `${RATE_LIMIT_PROBLEM} You don't need to do anything. GitThreads will try again at ${formatTime(at)}.`, `${RATE_LIMIT_PROBLEM} GitThreads stopped trying again.`);
}

function serverErrorState(context: ErrorContext): Retrying {
  const problem = context.savedCopy ? 'GitHub had a problem, so this may be out of date.' : 'GitHub had a problem.';
  return retrying(context, () => `${problem} GitThreads will try again in a moment.`, context.savedCopy ? 'GitHub is still having problems, so this may be out of date.' : 'GitHub is still having problems.');
}

/** Two errors give the reader the same reason. An `other` error's reason is its message. */
function sameReason(a: DescribableError, b: DescribableError): boolean {
  return a.kind === b.kind && (a.kind !== 'other' || (b.kind === 'other' && a.message === b.message));
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

const SAVED_COPY_NOTE = 'This may be out of date.';

/**
 * `null` when the pane shows nothing: with content on screen, the app banners answer a lost connection and a saved sign-in the app
 * can't read, and a banner above already gives the reason for content that is still on screen.
 *
 * A banner above that gives the same reason leaves missing content a muted title, since one reason said twice reads as two problems.
 * Under a banner with another reason, missing content is a warning, because a red section below a yellow banner looks like the worse problem.
 */
export function describeGithubError(error: DescribableError, subject: ErrorSubject, context: ErrorContext): ErrorEntry | null {
  const entry = describeAlone(error, subject, context);
  if (entry === null || context.statedAbove.length === 0) {
    return entry;
  }
  if (context.statedAbove.some((stated) => sameReason(stated, error))) {
    return context.contentShown ? null : { ...entry, description: null, variant: 'muted' };
  }
  return entry.variant === 'critical' ? { ...entry, variant: 'warning' } : entry;
}

/** A pull request that loaded without the replies GitHub sends separately. The app can't tell whether there were any. */
export const REPLIES_MISSING: ErrorEntry = {
  title: 'Some replies to review comments may be missing.',
  description: "Couldn't load these replies. GitThreads will try again the next time you open this pull request.",
  variant: 'warning',
  icon: AlertIcon,
  action: 'openOnGithub',
};

function describeAlone(error: DescribableError, subject: ErrorSubject, context: ErrorContext): ErrorEntry | null {
  const { contentShown, savedCopy } = context;
  const phrase = TARGET_PHRASES[subject.target];
  const noun = itemNoun(subject.itemType);
  const loadTitle = contentShown ? `Couldn't refresh ${phrase}.` : `Couldn't load ${phrase}.`;
  // A failed read is a warning, as Primer's degraded-experience pattern asks. Red is for an error the reader must resolve, so only missing content that waits on the reader's Try again is critical.
  const variant = 'warning';
  const withNote = (text: string) => (savedCopy ? `${text} ${SAVED_COPY_NOTE}` : text);

  switch (error.kind) {
    case 'offline':
      if (contentShown) {
        return null;
      }
      // Nothing failed, and the connection banner already gives the reason, so the title says what is missing.
      return { title: NOT_LOADED_TITLES[subject.target], description: 'Loading will start once GitThreads connects to GitHub.', variant: 'info', icon: AlertIcon, action: null };
    case 'rateLimited': {
      const state = rateLimitState(context);
      return { title: loadTitle, variant, icon: AlertIcon, ...state, description: withNote(state.description) };
    }
    case 'serverError':
      // A server error often passes within minutes, so once the app stops retrying, the reader can try again later.
      return { title: loadTitle, variant, icon: AlertIcon, ...serverErrorState(context) };
    case 'other':
      // What is left may pass on a second try, so the reader retries it, a few times.
      return { title: loadTitle, description: withNote(sentence(error.message)), variant: contentShown ? 'warning' : 'critical', icon: AlertIcon, action: context.retriesUsedUp ? 'openOnGithub' : 'retry' };
    case 'signInUnreadable':
      // The app banner states the cause and holds the Try again. With a conversation on screen the pane adds nothing. With none, the title says what is missing and the reader sees no loading state that never ends.
      return contentShown ? null : { title: loadTitle, description: null, variant: 'muted', icon: AlertIcon, action: null };
    // A lasting error is about the item, not the request, so with the content on screen the title names what happened to it.
    case 'forbidden':
      return {
        title: contentShown ? `You may have lost access to this ${noun}.` : loadTitle,
        description: withNote(forbiddenReason(context.authMethod)),
        variant,
        icon: AlertIcon,
        action: 'openOnGithub',
      };
    case 'notFound':
      return {
        title: contentShown ? `This ${noun} may have been deleted.` : loadTitle,
        description: withNote(contentShown ? 'You may also have lost access to it.' : `The ${noun} may have been deleted, or you lost access to it.`),
        variant,
        icon: AlertIcon,
        action: 'openOnGithub',
      };
    case 'restricted':
      return {
        title: contentShown ? restrictedTitle(error.org) : loadTitle,
        description: withNote(contentShown ? RESTRICTED_STEP : `${restrictedTitle(error.org)} ${RESTRICTED_STEP}`),
        variant,
        icon: AlertIcon,
        action: context.canUseToken ? 'useToken' : 'openOnGithub',
      };
  }
}

/** The result box offers these: its own link to the pull request, and a second delete. The box keeps the second delete disabled until the wait passes (back online, the rate limit's reset, or the server error's pause), and the description says when it will work. Once the budget is used up the second delete is gone. */
export type DeleteBranchActionId = 'viewPullRequest' | 'deleteAgain';

export type DeleteBranchEntry = {
  title: string;
  description: string;
  actions: DeleteBranchActionId[];
};

/** Where the failed press leaves the Delete branch budget: when the next press may work (epoch milliseconds, or `null` for now), and whether the presses are used up. */
export type DeleteBranchWait = { nextTryAt: number | null; usedUp: boolean };

const DELETE_BRANCH_TITLE = "Couldn't delete the branch.";

/**
 * `null` when the box shows nothing: the sign-in screen answers a session that ended, the app banner answers a saved sign-in the app
 * can't read, and a thread that left the local data takes the pane with it when the inbox reloads, so its pull request link would only be the fallback URL.
 */
export function describeDeleteBranchFailure(failure: DeleteBranchFailure, wait: DeleteBranchWait): DeleteBranchEntry | null {
  switch (failure.kind) {
    case 'refused':
      return { title: DELETE_BRANCH_TITLE, description: describeBranchRefusal(failure.reason), actions: ['viewPullRequest'] };
    case 'request':
      return describeRequestFailure(failure.error, wait);
  }
}

/** Why a branch stays, as a sentence. GitHub's own message passes through for a denial, because it names the rule that blocked the delete. */
export function describeBranchRefusal(reason: BranchRefusal): string {
  switch (reason.kind) {
    case 'notAPullRequest':
      return "This thread isn't a pull request.";
    case 'stillOpen':
      return 'The pull request is open.';
    case 'notMerged':
      return "The pull request isn't merged.";
    case 'branchGone':
      return 'The branch no longer exists.';
    case 'newCommits':
      return 'New commits were pushed after the pull request was merged or closed.';
    case 'defaultBranch':
      return "It's the repository's default branch.";
    case 'protected':
      return 'A branch protection rule or ruleset forbids deleting it.';
    case 'noAccess':
      return "You don't have write access to the repository the branch is in.";
    case 'noPullRequest':
      return "The pull request wasn't found.";
    case 'orgBlocked':
      return `${reason.org ?? 'The organization'} hasn't approved GitThreads. You can delete the branch on GitHub.`;
    case 'githubDenied':
      return reason.message;
  }
}

function describeRequestFailure(error: ConversationError, wait: DeleteBranchWait): DeleteBranchEntry | null {
  const actions: DeleteBranchActionId[] = wait.usedUp ? ['viewPullRequest'] : ['viewPullRequest', 'deleteAgain'];
  switch (error.kind) {
    case 'gone':
    case 'sessionEnded':
    case 'signInUnreadable':
      return null;
    case 'offline':
      return { title: DELETE_BRANCH_TITLE, description: wait.usedUp ? "Couldn't reach GitHub." : "Couldn't reach GitHub. You can delete the branch once GitThreads reconnects.", actions };
    case 'rateLimited':
      return {
        title: DELETE_BRANCH_TITLE,
        description: wait.usedUp ? RATE_LIMIT_PROBLEM : `${RATE_LIMIT_PROBLEM} You can delete the branch after ${formatTime(error.resumeAt)}.`,
        actions,
      };
    case 'serverError': {
      const problem = 'GitHub had a problem.';
      const description = wait.usedUp || wait.nextTryAt === null ? problem : `${problem} You can delete the branch at ${formatTime(new Date(wait.nextTryAt).toISOString())}.`;
      return { title: DELETE_BRANCH_TITLE, description, actions };
    }
    case 'other':
      return { title: DELETE_BRANCH_TITLE, description: sentence(error.message), actions };
    case 'notFound':
    case 'forbidden':
    case 'restricted':
      throw new Error(`Delete branch never returns a ${error.kind} request failure.`);
  }
}

/** What the Delete merged branches dialog says at its top, or in the middle of a run. */
export type DeleteMergedBranchesSituation =
  { kind: 'offline'; cause: OfflineCause } | { kind: 'rateLimited'; resumeAt: string } | { kind: 'running' } | { kind: 'allDeleted'; count: number } | { kind: 'someNotDeleted'; count: number } | { kind: 'serverError' } | { kind: 'signInUnreadable' };

/** The banner at the top of the Delete merged branches dialog. A rate limit's time is the one the app banner shows, so the caller passes it from the shared selector. */
export function describeDeleteMergedBranches(situation: DeleteMergedBranchesSituation): Message {
  const icons = { warning: AlertIcon, info: InfoIcon, success: CheckCircleIcon };
  const line = (title: string, description: string, variant: keyof typeof icons = 'warning'): Message => ({ title, description, variant, icon: icons[variant], hideTitle: true });
  switch (situation.kind) {
    case 'offline':
      return situation.cause === 'noInternet' ? line('Offline', "Can't delete branches while you're offline. Check your connection.") : line("Can't reach GitHub", "Can't delete branches while GitHub is unreachable.");
    case 'rateLimited':
      return line('Rate limited', `Can't delete branches while GitHub's rate limit is reached. You can delete them after ${formatTime(situation.resumeAt)}.`);
    case 'running':
      return line('Deleting', 'Deleting merged branches…', 'info');
    case 'allDeleted':
      return line('Deleted', `Deleted ${situation.count} merged ${situation.count === 1 ? 'branch' : 'branches'}.`, 'success');
    case 'someNotDeleted':
      return line('Not all deleted', `Couldn't delete ${situation.count} merged ${situation.count === 1 ? 'branch' : 'branches'}.`);
    case 'serverError':
      return line('Stopped', "Couldn't finish deleting merged branches. GitHub is having trouble.");
    case 'signInUnreadable':
      return line('Sign-in unreadable', `Couldn't read your GitHub sign-in. To try again, press Delete merged branches and ${platform() === 'macos' ? 'choose Always Allow when macOS asks' : 'allow access if your computer asks'}.`);
  }
}

/** Only macOS is known to ask with an Always Allow button, so other systems get no button name. */
function signInUnreadableText(): string {
  return `Couldn't read your GitHub sign-in. Press Try again, then ${platform() === 'macos' ? 'choose Always Allow when macOS asks' : 'allow access if your computer asks'}.`;
}

/** What the Sign out dialog says at its top when the queued changes could not be sent: the cause line, then what signing out now costs. A rate limit's time is the one the app banner shows, so the caller passes it from the shared selector. */
export function describeUnsentChanges(cause: UnsentCause, rateLimitResumeAt: string | null, offlineCause: OfflineCause): { title: string; lines: [string, string] } {
  const consequence = 'If you sign out now, your unsent changes will be lost.';
  switch (cause) {
    case 'offline':
      return offlineCause === 'noInternet'
        ? { title: 'Offline', lines: ["Can't send your recent changes while you're offline.", consequence] }
        : { title: "Can't reach GitHub", lines: ["Can't send your recent changes while GitHub is unreachable.", consequence] };
    case 'rateLimited':
      return { title: 'Rate limited', lines: [`Can't send your recent changes while GitHub's rate limit is reached.${rateLimitResumeAt === null ? '' : ` You can send them after ${formatTime(rateLimitResumeAt)}.`}`, consequence] };
    case 'signIn':
      return { title: 'Sign-in unreadable', lines: [signInUnreadableText(), consequence] };
    case 'githubTrouble':
      return { title: 'Changes not sent', lines: ["Couldn't send some changes to GitHub.", consequence] };
  }
}

export const DELETE_MERGED_BRANCHES_STARTED = 'Deleting merged branches.';

/** What a screen reader hears when a run ends, or `null` when another screen answers (the sign-in screen for a session that ended). */
export function describeDeleteMergedBranchesEnd(end: { kind: 'allDeleted'; deleted: number } | { kind: 'someNotDeleted'; notDeleted: number } | { kind: 'stopped'; stop: ConversationError; offlineCause: OfflineCause }): string | null {
  switch (end.kind) {
    case 'allDeleted':
      return `Deleted ${end.deleted} merged ${end.deleted === 1 ? 'branch' : 'branches'}.`;
    case 'someNotDeleted':
      return `Couldn't delete ${end.notDeleted} merged ${end.notDeleted === 1 ? 'branch' : 'branches'}.`;
    case 'stopped':
      switch (end.stop.kind) {
        case 'sessionEnded':
          return null;
        case 'offline':
          return end.offlineCause === 'noInternet' ? "Couldn't finish deleting merged branches. You're offline." : "Couldn't finish deleting merged branches. GitHub is unreachable.";
        case 'rateLimited':
          return "Couldn't finish deleting merged branches. GitHub's rate limit is reached.";
        case 'serverError':
        case 'other':
          return "Couldn't finish deleting merged branches. GitHub is having trouble.";
        case 'signInUnreadable':
          return "Couldn't read your GitHub sign-in.";
        case 'gone':
        case 'notFound':
        case 'forbidden':
        case 'restricted':
          throw new Error(`A bulk branch deletion never stops on a ${end.stop.kind} request failure.`);
      }
  }
}

/** What the sync can't get past, as the app banner shows it. */
export type SyncFailureKind = 'failing' | 'signInUnreadable';

export type SyncFailureNotice = {
  title: string;
  text: string;
  variant: 'warning' | 'critical';
  /** The banner's Try again. */
  tryAgain: boolean;
  /** The banner's View GitHub status, offered when it names an incident. */
  viewStatus: boolean;
};

export type SyncFailureContext = {
  retryAt: string | null;
  hasInbox: boolean;
  /** Names of GitHub's open incidents. The failing text blames GitHub when any is open. */
  incidents: string[];
};

/**
 * The failing banner stays yellow whatever is on screen. The sign-in banner is yellow over an inbox, which stays readable,
 * and red when there is none, since the reader has to fix it for anything to load.
 */
export function describeSyncFailure(kind: SyncFailureKind, context: SyncFailureContext): SyncFailureNotice {
  if (kind === 'failing') {
    if (context.retryAt === null) {
      throw new Error('A failing sync carries the time of its next try.');
    }
    const retry = `GitThreads will try again at ${formatTime(context.retryAt)}.`;
    const text = context.incidents.length === 0 ? `Couldn't update your inbox. You don't need to do anything. ${retry}` : `Couldn't update your inbox because GitHub has ${context.incidents.length === 1 ? 'an incident' : 'incidents'}. ${retry}`;
    return {
      title: "Couldn't update your inbox",
      text,
      variant: 'warning',
      tryAgain: false,
      viewStatus: context.incidents.length > 0,
    };
  }
  return {
    title: "Couldn't read your GitHub sign-in",
    text: signInUnreadableText(),
    variant: context.hasInbox ? 'warning' : 'critical',
    tryAgain: true,
    viewStatus: false,
  };
}

/**
 * The banner for an outage GitHub ties to a service the app needs, named by `services`. The inbox stays readable, so it is a warning.
 * While the sync is failing, `retryAt` is the time of its next try, and this banner states it in place of the failing banner.
 */
export function describeGithubOutage(services: string[], retryAt: string | null): { title: string; text: string } {
  const where = services.length > 2 ? 'several services' : services.join(' and ');
  const text =
    retryAt === null ? `GitHub reports an outage in ${where}. Some updates may not reach GitThreads until it's fixed.` : `Couldn't update your inbox because GitHub has an outage in ${where}. GitThreads will try again at ${formatTime(retryAt)}.`;
  return { title: 'GitHub outage', text };
}

/** "items" when the action targets attention items (a Need attention view), "threads" otherwise. */
export type Noun = 'items' | 'threads' | 'posts';

/** The user's own action could not be saved on the user's computer. A full disk is the realistic cause. */
export function describeLocalFailure(kind: TriageKind, noun: Noun): string {
  return `${LOCAL_FAILURES[kind](noun)} Free up disk space on your computer, then try again.`;
}

const REMINDER_FAILURES = {
  set: "Couldn't set the reminder.",
  remove: "Couldn't remove the reminder.",
  seen: "Couldn't mark the reminder as opened.",
};

/** A reminder could not be saved on the user's computer, for the same likely cause. */
export function describeReminderFailure(change: keyof typeof REMINDER_FAILURES): string {
  return `${REMINDER_FAILURES[change]} Free up disk space on your computer, then try again.`;
}

const LOCAL_FAILURES: Record<TriageKind, (noun: Noun) => string> = {
  done: (noun) => `Couldn't mark ${noun} as done.`,
  read: (noun) => `Couldn't mark ${noun} as read.`,
  unread: (noun) => `Couldn't mark ${noun} as unread.`,
  unsubscribe: (noun) => `Couldn't unsubscribe from ${noun}.`,
  subscribe: (noun) => `Couldn't subscribe to ${noun}.`,
  bookmark: (noun) => `Couldn't bookmark ${noun}.`,
  unbookmark: () => "Couldn't remove the bookmarks.",
};

/** Done or Read refused because GitHub would also mark activity a held sync brought and the user hasn't seen. */
export function describeNewUpdatesRefusal(kind: 'done' | 'read', threadCount: number): string {
  const verb = kind === 'done' ? 'mark as done' : 'mark as read';
  return threadCount === 1 ? `Can't ${verb} because this thread has new updates.` : `Can't ${verb} because some of these threads have new updates.`;
}

/** What a failing queued change would have done, after "Couldn't". Unread and the bookmarks never reach GitHub, so they never fail in the queue. */
const QUEUED_VERBS: Record<TriageKind, string> = {
  done: 'mark threads as done',
  read: 'mark threads as read',
  unread: 'mark threads as unread',
  unsubscribe: 'unsubscribe from threads',
  subscribe: 'subscribe to threads',
  bookmark: 'bookmark threads',
  unbookmark: 'remove the bookmarks',
};

/**
 * The notice for queued changes that keep failing, or `null` when nothing is failing or the next sync time is not known yet.
 * Auto-done alone and a mix of kinds get their own wording, since the user pressed nothing for auto-done.
 */
export function describeQueueFailing({ kinds, autoDone, retryAt }: QueueFailing): string | null {
  if (retryAt === null || (kinds.length === 0 && !autoDone)) {
    return null;
  }
  const retry = `You don't need to do anything. GitThreads will try again at ${formatTime(retryAt)}.`;
  if (kinds.length === 0) {
    return `Auto-done couldn't mark threads as done. ${retry}`;
  }
  if (kinds.length === 1 && !autoDone) {
    return `Couldn't ${QUEUED_VERBS[kinds[0]]}. ${retry}`;
  }
  return `Couldn't update threads. ${retry}`;
}

/** The shortcut keys' actions that need GitHub, after "Can't". */
const SHORTCUT_VERBS: Partial<Record<TriageKind, string>> = {
  done: 'mark as done',
  read: 'mark as read',
  subscribe: 'subscribe',
  unsubscribe: 'unsubscribe',
};

/**
 * What a screen reader hears when a shortcut key asks for an action that needs GitHub while it can't be reached. A keyboard user sees
 * no tooltip, so it names the action. The rate limit's time stays in the app banner.
 */
export function describeBlockedShortcut(kind: TriageKind, offlineCause: OfflineCause | null): string {
  const verb = SHORTCUT_VERBS[kind];
  if (verb === undefined) {
    throw new Error(`The ${kind} shortcut never needs GitHub`);
  }
  switch (offlineCause) {
    case 'noInternet':
      return `Can't ${verb} while you're offline.`;
    case 'githubUnreachable':
      return `Can't ${verb} while GitHub is unreachable.`;
    case null:
      return `Can't ${verb} while GitHub's rate limit is reached.`;
  }
}

/** What a screen reader hears when a shortcut key asks to change the subscription of threads that have none to change. */
export function describeNoSubscription(kind: 'subscribe' | 'unsubscribe'): string {
  return kind === 'subscribe' ? 'Nothing to subscribe to.' : 'Nothing to unsubscribe from.';
}

/** The reason a button that needs GitHub is unavailable: offline, or until the shown rate limit ends. `null` when GitHub is reachable. */
export function describeUnavailable(offlineCause: OfflineCause | null, rateLimitResumeAt: string | null): string | null {
  if (offlineCause !== null) {
    return offlineCause === 'noInternet' ? 'Unavailable offline' : "Can't reach GitHub";
  }
  return rateLimitResumeAt === null ? null : `Unavailable until ${formatTime(rateLimitResumeAt)}`;
}

/**
 * The Settings page's banner for a lost connection or a rate limit. Settings save on the user's computer, so only what asks GitHub waits:
 * the bot name lookup and Replace token. `null` while GitHub is reachable.
 */
export function describeSettingsConnection(offlineCause: OfflineCause | null, rateLimitResumeAt: string | null): { title: string; text: string } | null {
  if (offlineCause === 'githubUnreachable') {
    return { title: "Can't reach GitHub", text: "Can't reach GitHub. Actions that need GitHub are unavailable until GitThreads connects." };
  }
  if (offlineCause === 'noInternet') {
    return { title: 'Offline', text: "You're offline. Check your internet connection. Some actions on this page need GitHub and will work when you're back online." };
  }
  if (rateLimitResumeAt !== null) {
    return { title: 'Rate limited', text: `GitHub's rate limit was reached. You don't need to do anything. Some actions on this page need GitHub and will work again at ${formatTime(rateLimitResumeAt)}.` };
  }
  return null;
}

/** What a failed sign-in request says when the cause is GitHub or the connection, not the token. */
export type SignInProblem = { kind: 'offline' } | { kind: 'rateLimited'; resumeAt: string } | { kind: 'serverError' };

/** `replaceToken` is Replace token in Settings, and `readProjectChanges` is turning on Read project changes. Each words the errors for that action. */
export type SignInPurpose = 'signIn' | 'replaceToken' | 'readProjectChanges';

/** Shown under the Read project changes switch when turning it on fails for a reason that has no text of its own. */
export const READ_PROJECT_CHANGES_FAILED = "Couldn't turn on Read project changes. Try again.";

const SERVER_ERROR_TEXT: Record<SignInPurpose, string> = {
  signIn: "Couldn't sign in. GitHub is having trouble. Try again in a few minutes.",
  replaceToken: "Couldn't replace the token. GitHub is having trouble. Try again in a few minutes.",
  readProjectChanges: "Couldn't turn on Read project changes. GitHub is having trouble. Try again in a few minutes.",
};

const RATE_LIMITED_TEXT: Record<SignInPurpose, (time: string) => string> = {
  signIn: (time) => `Can't sign in while GitHub's rate limit is reached. You can sign in after ${time}.`,
  replaceToken: (time) => `Can't replace the token while GitHub's rate limit is reached. Try again after ${time}.`,
  readProjectChanges: (time) => `Can't turn on Read project changes while GitHub's rate limit is reached. Try again after ${time}.`,
};

/** Narrows a sign-in failure to the three kinds that are about GitHub or the connection, not the token. */
export function isSignInProblem<T extends SignInError | DeviceSignInFailure>(failure: T): failure is Extract<T, SignInProblem> {
  return failure.kind === 'offline' || failure.kind === 'rateLimited' || failure.kind === 'serverError';
}

/** The sign-in screen has no sync and no app banner, so a banner at the top of the screen states each reason itself. A rate limit is a warning because the buttons wait it out. */
export function describeSignInProblem(problem: SignInProblem, purpose: SignInPurpose = 'signIn'): { title: string; text: string; variant: 'warning' | 'critical' } {
  switch (problem.kind) {
    case 'offline':
      return { title: "Can't reach GitHub", text: "Couldn't reach GitHub. Check your connection and try again.", variant: 'warning' };
    case 'rateLimited':
      return { title: 'Rate limited', text: RATE_LIMITED_TEXT[purpose](formatTime(problem.resumeAt)), variant: 'warning' };
    case 'serverError':
      return { title: 'GitHub is having trouble', text: SERVER_ERROR_TEXT[purpose], variant: 'critical' };
  }
}

/** Shown under a settings switch when saving it fails. The only cause is the local database refusing a write, such as a full disk. */
export const SETTING_SAVE_FAILED = "Couldn't save this setting. Free up disk space on your computer, then try the switch again.";

/** Shown under an Auto-done rule when deleting it fails, for the same reason as `SETTING_SAVE_FAILED`. */
export const AUTO_DONE_RULE_DELETE_FAILED = "Couldn't delete this rule. Free up disk space on your computer, then try again.";

/** Shown beside the rule form's buttons when saving fails, for the same reason as `SETTING_SAVE_FAILED`. */
export const AUTO_DONE_RULE_SAVE_FAILED = "Couldn't save this rule. Free up disk space on your computer, then try again.";

export const AUTO_DONE_RULE_EXISTS = 'Another rule already has these conditions. Change at least one condition to save this rule.';

/** A banner in the rule form about existing rules, which are listed between its title and what to do next. */
export type ExistingRulesText = { title: string; next: string };

/** Saving was refused because an existing rule already does everything the draft does. */
export function describeAutoDoneCovered(editing: boolean): ExistingRulesText {
  const draft = editing ? 'your edited rule' : 'your new rule';
  return { title: `${capitalize(draft)} is already covered by an existing rule`, next: `To save ${draft}, change its conditions.` };
}

/** The draft overlaps `count` existing rules and can still be saved. `subject` is what it matches, such as "pull requests". */
export function describeAutoDoneOverlap(editing: boolean, count: number, subject: string): ExistingRulesText {
  const draft = editing ? 'your edited rule' : 'your new rule';
  const one = count === 1;
  return {
    title: `${capitalize(draft)} overlaps with ${one ? 'an existing rule' : 'existing rules'}`,
    next: `You can still save ${draft}. ${capitalize(subject)} that match ${one ? 'either rule' : 'any of these rules'} will be marked as done.`,
  };
}

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export const AUTO_DONE_RULE_TOO_BROAD = 'This rule would match almost every thread. Add a label, repository, or activity, or choose only some of the types or statuses.';

/** Shown on a condition of the rule form that has no value. */
export function describeEmptyCondition(value: 'author' | 'label' | 'repository' | 'type' | 'status' | 'activity'): string {
  return `Choose at least one ${value}.`;
}

/**
 * The GitHub changelog feed failed and no posts are stored, so the list has nothing to show. The app checks again on its own,
 * so there is no action. The offline banner already gives the reason, so under it only the title shows.
 */
export function describeNewsLoadFailure({ offline, nextCheckAt }: { offline: boolean; nextCheckAt: string }): Omit<Message, 'action'> {
  const title = "Couldn't load the GitHub news";
  if (offline) {
    return { title, description: null, variant: 'muted', icon: AlertIcon };
  }
  return { title, description: `GitThreads will check again at ${formatTime(nextCheckAt)}.`, variant: 'warning', icon: AlertIcon };
}
