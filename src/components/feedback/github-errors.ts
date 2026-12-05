import { AlertIcon } from '@primer/octicons-react';
import type { AuthMethod } from '../../ipc/bindings/AuthMethod';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import { formatTime } from '../app-shell/format-time';
import type { Message } from './message';

export type ActionId = 'retry' | 'openOnGithub' | 'useToken';

/** One action at most: the one step that can help now, or `null` when the app is already handling it or nothing can. */
export type ErrorEntry = Omit<Message, 'action'> & {
  action: ActionId | null;
  /** Set while Try again is shown but cannot work yet: why, and when it will. The pane sets it as the button's description. */
  unavailableReason?: string;
};

export type ErrorSubject = {
  /** What the failed request was about. It fills the title and phrases like "this conversation". */
  target: 'conversation' | 'pullRequest' | 'prChecks';
  /** The thread's subject type. It names the item in "This pull request may have been deleted". */
  itemType: SubjectType;
};

export type ErrorContext = {
  authMethod: AuthMethod | null;
  /** The content is on screen, so the message is a warning banner above it rather than a stand-in for the content. */
  contentShown: boolean;
  /** The content on screen is a saved copy GitHub hasn't confirmed, so the message says it may be out of date. */
  savedCopy: boolean;
  /** When GitThreads will try again by itself, or null when it will not. */
  autoRetryAt: string | null;
  /** When Try again turns on, or null when it works now. It is also set while an automatic retry is scheduled. */
  retryAt: string | null;
  /** The reader's tries are spent, so the message offers Open on GitHub in place of Try again. */
  retriesUsedUp: boolean;
  /** The token panel can be opened from here. */
  canUseToken: boolean;
};

const TARGET_PHRASES: Record<ErrorSubject['target'], string> = {
  conversation: 'this conversation',
  pullRequest: 'this pull request',
  prChecks: 'PR checks',
};

const NOT_LOADED_TITLES: Record<ErrorSubject['target'], string> = {
  conversation: "This conversation isn't loaded yet.",
  pullRequest: "This pull request isn't loaded yet.",
  prChecks: "PR checks aren't loaded yet.",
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

type Retrying = { description: string; action: ActionId | null; unavailableReason?: string };

/** What the message says and offers, by where the fetch is in its retry schedule: an automatic retry is scheduled, Try again is waiting, Try again is ready, or the tries are used up. */
function retrying(problem: string, context: ErrorContext, usedUp: { description: string }): Retrying {
  if (context.retriesUsedUp) {
    return { ...usedUp, action: 'openOnGithub' };
  }
  if (context.retryAt !== null && context.autoRetryAt === null) {
    const unavailableReason = `You can try again at ${formatTime(context.retryAt)}.`;
    return { description: `${problem} ${unavailableReason}`, action: 'retry', unavailableReason };
  }
  return { description: problem, action: context.autoRetryAt === null ? 'retry' : null };
}

function rateLimitState(resumeAt: string, context: ErrorContext): Retrying {
  if (context.autoRetryAt !== null) {
    return { description: `${RATE_LIMIT_PROBLEM} GitThreads will try again at ${formatTime(context.autoRetryAt)}.`, action: null };
  }
  return retrying(RATE_LIMIT_PROBLEM, context, { description: `${RATE_LIMIT_PROBLEM} It resets at ${formatTime(resumeAt)}.` });
}

function serverErrorState(context: ErrorContext): Retrying {
  const problem = context.savedCopy ? 'GitHub had a problem, so this may be out of date.' : 'GitHub had a problem.';
  if (context.autoRetryAt !== null) {
    return { description: `${problem} GitThreads will try again in a moment.`, action: null };
  }
  return retrying(problem, context, { description: context.savedCopy ? 'GitHub is still having problems, so this may be out of date.' : 'GitHub is still having problems.' });
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

const SAVED_COPY_NOTE = 'This may be out of date.';

/** `null` when the pane shows nothing: the sign-in screen answers a session that ended, the inbox reload answers a thread that left the data, and the connection banner already says the app is offline. */
export function describeGithubError(error: ConversationError, subject: ErrorSubject, context: ErrorContext): ErrorEntry | null {
  const { contentShown, savedCopy } = context;
  const phrase = TARGET_PHRASES[subject.target];
  const noun = itemNoun(subject.itemType);
  const loadTitle = contentShown ? `Couldn't refresh ${phrase}.` : `Couldn't load ${phrase}.`;
  const variant = contentShown ? 'warning' : 'critical';
  const withNote = (text: string) => (savedCopy ? `${text} ${SAVED_COPY_NOTE}` : text);

  switch (error.kind) {
    case 'gone':
    case 'sessionEnded':
      return null;
    case 'offline':
      if (contentShown) {
        return null;
      }
      // Nothing failed, and the connection banner already says the app is offline, so the title says what is missing.
      return { title: NOT_LOADED_TITLES[subject.target], description: "It will load when you're back online.", variant: 'info', icon: AlertIcon, action: null };
    case 'rateLimited': {
      const state = rateLimitState(error.resumeAt, context);
      return { title: loadTitle, variant, icon: AlertIcon, ...state, description: withNote(state.description) };
    }
    case 'serverError':
      // A server error often passes within minutes, so once the app stops retrying, the reader can try again later.
      return { title: loadTitle, variant, icon: AlertIcon, ...serverErrorState(context) };
    case 'other':
      // What is left can pass once the reader fixes it, such as a locked credential store, so the reader retries it, a few times.
      return { title: loadTitle, description: withNote(sentence(error.message)), variant, icon: AlertIcon, action: context.retriesUsedUp ? 'openOnGithub' : 'retry' };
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
        variant: 'warning',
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
 * `null` when the box shows nothing: the sign-in screen answers a session that ended, and a thread that left the local data
 * takes the pane with it when the inbox reloads, so its pull request link would only be the fallback URL.
 */
export function describeDeleteBranchFailure(failure: DeleteBranchFailure, wait: DeleteBranchWait): DeleteBranchEntry | null {
  switch (failure.kind) {
    case 'refused':
      return { title: DELETE_BRANCH_TITLE, description: failure.reason, actions: ['viewPullRequest'] };
    case 'githubDenied':
      return { title: DELETE_BRANCH_TITLE, description: failure.message, actions: ['viewPullRequest'] };
    case 'request':
      return describeRequestFailure(failure.error, wait);
  }
}

function describeRequestFailure(error: ConversationError, wait: DeleteBranchWait): DeleteBranchEntry | null {
  const actions: DeleteBranchActionId[] = wait.usedUp ? ['viewPullRequest'] : ['viewPullRequest', 'deleteAgain'];
  switch (error.kind) {
    case 'gone':
    case 'sessionEnded':
      return null;
    case 'offline':
      return { title: DELETE_BRANCH_TITLE, description: wait.usedUp ? "Couldn't reach GitHub." : "Couldn't reach GitHub. You can delete the branch once you're back online.", actions };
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
