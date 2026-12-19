import { Dialog, Stack, Text, ToggleSwitch } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { ReadProjectChangesSettings } from '../../ipc/bindings/ReadProjectChangesSettings';
import { cancelDeviceSignIn, getReadProjectChanges, isSignInError, openLink, setReadProjectChanges } from '../../ipc/commands';
import { onDeviceSignInFailed, onReadProjectChangesChanged } from '../../ipc/events';
import { useSessionStore } from '../../store/session-store';
import { describeSignInProblem, isSignInProblem, READ_PROJECT_CHANGES_FAILED, SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { DeviceCodeView } from '../sign-in/device-code-view';
import { failureText } from '../sign-in/device-failure-text';
import styles from './permissions-settings.module.css';

const TOKEN_SETTINGS_URL = 'https://github.com/settings/tokens';

/** A turn-on failure about GitHub or the connection gets the catalog's wording for this action. */
function turnOnFailureText(reason: unknown): string {
  return isSignInError(reason) && isSignInProblem(reason) ? describeSignInProblem(reason, 'readProjectChanges').text : READ_PROJECT_CHANGES_FAILED;
}

const DESCRIPTION = [
  "Shows when a thread is added to or removed from a project, or the thread's status in the project changes.",
  'Requires the `read:project` scope. This scope can read every GitHub project you have access to, including private ones.',
];
const BROWSER_LINE = 'When you turn on this setting, GitHub opens in your browser to approve the scope.';
const TOKEN_LINE = 'Go to [token settings] and add the `read:project` scope to your token, then turn on this setting.';

const SCOPE_MISSING = "Your token doesn't have the `read:project` scope. Go to [GitHub] and add it to your token, then turn on this setting.";
const SCOPE_WRITE_ACCESS = 'Your token has the `project` scope, which can also change your projects. Go to [GitHub] and select `read:project` instead, then turn on this setting.';
const TURNED_OFF_TOKEN = "This setting was turned off because your token doesn't have the `read:project` scope. Go to [GitHub] and add it to your token, then turn the setting back on.";
const TURNED_OFF_BROWSER = "This setting was turned off because GitThreads doesn't have permission to read your projects. Turn the setting back on, then approve the `read:project` scope on GitHub.";

/** Text with `code` spans and one [link] in it. Keeping one string per message lets the screen reader announcement use the same words. */
function plain(text: string): string {
  return text.replace(/[`[\]]/g, '');
}

function rich(text: string, onLink?: () => void): ReactNode {
  return text.split(/(`[^`]+`|\[[^\]]+\])/).map((part, index) => {
    if (part.startsWith('`')) {
      return (
        <code key={index} className={styles.code}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('[')) {
      return (
        <Link key={index} underline as="button" type="button" onClick={onLink}>
          {part.slice(1, -1)}
        </Link>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

type Message = { variant: 'warning' | 'critical'; text: string; onLink?: () => void };

export function PermissionsIntro() {
  return (
    <Text as="p" size="medium" className={styles.intro}>
      Optional features that need extra GitHub permissions.
    </Text>
  );
}

export function PermissionsSettings() {
  const authMethod = useSessionStore((state) => state.session?.authMethod);
  const browserSignIn = authMethod === 'oauth';
  const [settings, setSettings] = useState<ReadProjectChangesSettings | null>(null);
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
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
      setFailure(isSignInProblem(reason) ? describeSignInProblem(reason, 'readProjectChanges').text : failureText(reason));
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
      setFailure(next ? turnOnFailureText(reason) : SETTING_SAVE_FAILED);
    } finally {
      setBusy(false);
    }
  }

  function cancelFlow() {
    flowActive.current = false;
    setCode(null);
    cancelDeviceSignIn().catch(() => undefined);
  }

  // Scopes are edited on the token settings page, so every "Go to GitHub" link for a token opens it.
  const openTokenSettings = () => void openLink(TOKEN_SETTINGS_URL);

  let message: Message | null = null;
  if (failure !== null) {
    message = { variant: 'critical', text: failure };
  } else if (settings !== null && !settings.enabled) {
    if (!browserSignIn && tried && settings.scopeStatus === 'missing') {
      message = { variant: 'warning', text: SCOPE_MISSING, onLink: openTokenSettings };
    } else if (!browserSignIn && tried && settings.scopeStatus === 'writeAccess') {
      message = { variant: 'warning', text: SCOPE_WRITE_ACCESS, onLink: openTokenSettings };
    } else if (settings.turnedOffByApp) {
      message = browserSignIn ? { variant: 'warning', text: TURNED_OFF_BROWSER } : { variant: 'warning', text: TURNED_OFF_TOKEN, onLink: openTokenSettings };
    }
  }
  useAnnounceOnShow(message === null ? null : plain(message.text));

  if (settings === null) {
    return null;
  }

  return (
    <Stack gap="condensed">
      <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
        <Text id={labelId} size="medium" weight="semibold">
          Read project changes
        </Text>
        <ToggleSwitch aria-labelledby={labelId} aria-describedby={message === null ? descriptionId : `${descriptionId} ${messageId}`} size="small" checked={settings.enabled} loading={busy} onChange={(next) => void change(next)} />
      </Stack>
      <Stack id={descriptionId} gap="condensed">
        {DESCRIPTION.map((line) => (
          <Text key={line} as="p" size="small" className={styles.caption}>
            {rich(line)}
          </Text>
        ))}
        <Text as="p" size="small" className={styles.caption}>
          {browserSignIn ? BROWSER_LINE : rich(TOKEN_LINE, openTokenSettings)}
        </Text>
      </Stack>
      {message === null ? null : (
        <InlineMessage id={messageId} variant={message.variant}>
          <span>{rich(message.text, message.onLink)}</span>
        </InlineMessage>
      )}
      {code === null ? null : (
        <Dialog title="Approve on GitHub" width="large" onClose={cancelFlow}>
          <DeviceCodeView code={code} onCancel={cancelFlow} />
        </Dialog>
      )}
    </Stack>
  );
}
