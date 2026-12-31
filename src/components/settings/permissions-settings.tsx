import { Dialog, Stack, ToggleSwitch } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { ReadProjectChangesSettings } from '../../ipc/bindings/ReadProjectChangesSettings';
import { cancelDeviceSignIn, getReadProjectChanges, isSignInError, setReadProjectChanges } from '../../ipc/commands';
import { onDeviceSignInFailed, onReadProjectChangesChanged } from '../../ipc/events';
import { useSessionStore } from '../../store/session-store';
import { describeSignInProblem, isSignInProblem, READ_PROJECT_CHANGES_FAILED, SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { ExternalLinkButton } from '../external-button';
import { InlineCode } from '../inline-code';
import type { PageLink } from '../page-link';
import { DeviceCodeView } from '../sign-in/device-code-view';
import { failureText } from '../sign-in/device-failure-text';
import { neededScopes } from '../sign-in/needed-scopes';
import { SectionIntro } from './section-intro';
import { SettingBox } from './setting-box';
import { SettingRow } from './setting-row';
import styles from './permissions-settings.module.css';

// Scopes are edited on the token settings page, so every "Go to GitHub" link for a token opens it.
const TOKEN_SETTINGS: PageLink = { url: 'https://github.com/settings/tokens' };

const DESCRIPTION = [
  "Shows when a thread is added to or removed from a project, or the thread's status in the project changes. Also shows the projects of an issue or pull request in its details.",
  'Requires the `read:project` scope. This scope can read every GitHub project you have access to, including private ones.',
];
const BROWSER_LINE = 'When you turn on this setting, GitThreads shows a code to enter on GitHub.';
const TOKEN_LINE = 'Go to [token settings] and add the `read:project` scope to your token, then turn on this setting.';

const SCOPE_MISSING = "Your token doesn't have the `read:project` scope. Go to [GitHub] and add it to your token, then turn on this setting.";
const SCOPE_WRITE_ACCESS = 'Your token has the `project` scope, which can also change your projects. Go to [GitHub] and select `read:project` instead, then turn on this setting.';
const TURNED_OFF_TOKEN = "This setting was turned off because your token doesn't have the `read:project` scope. Go to [GitHub] and add it to your token, then turn the setting back on.";
const TURNED_OFF_BROWSER = "This setting was turned off because GitThreads doesn't have permission to read your projects. Turn the setting back on, then approve the `read:project` scope on GitHub.";

/** Text with `code` spans and one [link] in it. Keeping one string per message lets the screen reader announcement use the same words. */
function plain(text: string): string {
  return text.replace(/[`[\]]/g, '');
}

function rich(text: string, link?: PageLink): ReactNode {
  return text.split(/(`[^`]+`|\[[^\]]+\])/).map((part, index) => {
    if (part.startsWith('`')) {
      return <InlineCode key={index}>{part.slice(1, -1)}</InlineCode>;
    }
    if (part.startsWith('[')) {
      if (link === undefined) {
        throw new Error(`A message with a link has no page to open: ${text}`);
      }
      return (
        <ExternalLinkButton key={index} link={link}>
          {part.slice(1, -1)}
        </ExternalLinkButton>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

type Message = { variant: 'warning' | 'critical'; text: string; link?: PageLink };

function critical(text: string): Message {
  return { variant: 'critical', text };
}

function codeSpans(scopes: string[]): string[] {
  return scopes.map((scope) => `\`${scope}\``);
}

/** A turn-on failure about the token's scopes says how to fix them, and one about GitHub or the connection gets the catalog's wording for this action. */
function turnOnFailure(reason: unknown): Message {
  if (!isSignInError(reason)) {
    return critical(READ_PROJECT_CHANGES_FAILED);
  }
  if (reason.kind === 'extraScopes' || reason.kind === 'missingScopes') {
    // The setting is still off, so the scopes to select include the one this setting adds.
    const needed = codeSpans(neededScopes(true));
    const list = `${needed.slice(0, -1).join(', ')}, and ${needed[needed.length - 1]}`;
    const text =
      reason.kind === 'extraScopes'
        ? `Your token has scopes GitThreads doesn't use: ${codeSpans(reason.extra).join(', ')}. Go to [GitHub] and keep only ${list} selected, then turn on this setting.`
        : `Your token is missing scopes: ${codeSpans(reason.missing).join(', ')}. Go to [GitHub] and select ${list}, then turn on this setting.`;
    return { variant: 'warning', text, link: TOKEN_SETTINGS };
  }
  return critical(isSignInProblem(reason) ? describeSignInProblem(reason, 'readProjectChanges').text : READ_PROJECT_CHANGES_FAILED);
}

export function PermissionsIntro() {
  return <SectionIntro paragraphs={['Optional features that need extra GitHub permissions.']} />;
}

export function PermissionsSettings() {
  const authMethod = useSessionStore((state) => state.session?.authMethod);
  const browserSignIn = authMethod === 'oauth';
  const [settings, setSettings] = useState<ReadProjectChangesSettings | null>(null);
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Message | null>(null);
  // The token's scope status describes the last turn-on attempt, so it shows only after one in this visit.
  const [tried, setTried] = useState(false);
  const flowActive = useRef(false);
  const labelId = useId();
  const descriptionId = useId();
  const messageId = useId();

  const reload = useCallback(async () => {
    const next = await getReadProjectChanges();
    setSettings(next);
    if (next.enabled) {
      setTried(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      reload().catch(() => undefined);
    };
    refresh();
    const unlisten = onReadProjectChangesChanged(() => {
      if (active) {
        refresh();
      }
    }).catch(() => null);
    return () => {
      active = false;
      void unlisten.then((stop) => stop?.());
    };
  }, [reload]);

  useEffect(() => {
    const unlisten = onDeviceSignInFailed(({ reason }) => {
      if (!flowActive.current) {
        return;
      }
      flowActive.current = false;
      setCode(null);
      setFailure(critical(isSignInProblem(reason) ? describeSignInProblem(reason, 'readProjectChanges').text : failureText(reason, 'readProjectChanges')));
    }).catch(() => null);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  // Leaving the section ends a flow that is still waiting.
  useEffect(
    () => () => {
      if (flowActive.current) {
        flowActive.current = false;
        cancelDeviceSignIn().catch(() => undefined);
      }
    },
    []
  );

  // GitHub granted the scope, so the flow is over and the dialog has nothing left to wait for.
  const enabled = settings?.enabled ?? false;
  useEffect(() => {
    if (enabled) {
      flowActive.current = false;
      setCode(null);
    }
  }, [enabled]);

  async function change(next: boolean) {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      if (next) {
        setTried(!browserSignIn);
        const started = await setReadProjectChanges(true);
        if (started !== null) {
          flowActive.current = true;
          setCode(started);
        }
      } else {
        setTried(false);
        await setReadProjectChanges(false);
      }
      await reload();
    } catch (reason) {
      setFailure(next ? turnOnFailure(reason) : critical(SETTING_SAVE_FAILED));
    } finally {
      setBusy(false);
    }
  }

  function cancelFlow() {
    flowActive.current = false;
    setCode(null);
    cancelDeviceSignIn().catch(() => undefined);
  }

  let message: Message | null = failure;
  if (message === null && settings !== null && !settings.enabled) {
    if (!browserSignIn && tried && settings.scopeStatus === 'missing') {
      message = { variant: 'warning', text: SCOPE_MISSING, link: TOKEN_SETTINGS };
    } else if (!browserSignIn && tried && settings.scopeStatus === 'writeAccess') {
      message = { variant: 'warning', text: SCOPE_WRITE_ACCESS, link: TOKEN_SETTINGS };
    } else if (settings.turnedOffByApp) {
      message = browserSignIn ? { variant: 'warning', text: TURNED_OFF_BROWSER } : { variant: 'warning', text: TURNED_OFF_TOKEN, link: TOKEN_SETTINGS };
    }
  }
  useAnnounceOnShow(message === null ? null : plain(message.text));

  if (settings === null) {
    return null;
  }

  return (
    <>
      <SettingBox>
        <SettingRow
          label="Read project changes"
          labelId={labelId}
          strong
          description={
            <Stack gap="condensed">
              {DESCRIPTION.map((line) => (
                <p key={line} className={styles.paragraph}>
                  {rich(line)}
                </p>
              ))}
              <p className={styles.paragraph}>{browserSignIn ? BROWSER_LINE : rich(TOKEN_LINE, TOKEN_SETTINGS)}</p>
            </Stack>
          }
          descriptionId={descriptionId}
          control={<ToggleSwitch aria-labelledby={labelId} aria-describedby={message === null ? descriptionId : `${descriptionId} ${messageId}`} size="small" checked={settings.enabled} loading={busy} onChange={(next) => void change(next)} />}
          message={
            message === null ? null : (
              <InlineMessage id={messageId} variant={message.variant}>
                <span>{rich(message.text, message.link)}</span>
              </InlineMessage>
            )
          }
        />
      </SettingBox>
      {code === null ? null : (
        <Dialog title="Approve on GitHub" width="large" onClose={cancelFlow}>
          <DeviceCodeView code={code} onCancel={cancelFlow} />
        </Dialog>
      )}
    </>
  );
}
