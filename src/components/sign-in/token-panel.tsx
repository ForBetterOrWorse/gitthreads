import { EyeClosedIcon, EyeIcon, TriangleRightIcon } from '@primer/octicons-react';
import { Button, Details, FormControl, Stack, TextInput, Tooltip, VisuallyHidden } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { openLink } from '../../ipc/commands';
import { BannerSlot } from '../app-shell/banner-slot';
import { describeSignInProblem, type SignInPurpose } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { NEW_TOKEN_URL } from './new-token-url';
import { OtherAccountBanner, otherAccountText } from './other-account-banner';
import { ScopeIllustration } from './scope-illustration';
import { storageText } from './storage-text';
import styles from './token-panel.module.css';

const SSO_NOTE = 'If your organization uses SAML single sign-on, authorize the token for it.';
const MISSING_LEAD = 'The token is missing scopes:';
const MISSING_FIX = 'Go to GitHub and update the token settings.';
const EXTRA_LEAD = "The token has scopes GitThreads doesn't use:";
const EXTRA_FIX_START = 'Go to GitHub and keep only';
const EXTRA_FIX_END = 'selected.';
const NEEDED_SCOPES = ['notifications', 'read:org', 'repo'];
const PROJECT_SCOPE = 'read:project';

function neededScopes(keepProjectScope: boolean): string[] {
  return keepProjectScope ? [...NEEDED_SCOPES, PROJECT_SCOPE] : NEEDED_SCOPES;
}

type TokenPanelProps = {
  /** Resolves when the token is accepted. Rejects when it is refused, after `error` is set. */
  onSubmit: (token: string) => Promise<void>;
  error: SignInError | null;
  busy: boolean;
  submitLabel?: string;
  /** Shown under the field, where a refusal shows, once the token is accepted, until the field changes. Without it, the parent shows the outcome. */
  successText?: string;
  /** In mock mode, two fixture tokens for the same account, shown as the field's placeholder so a replacement can switch between them. */
  mockTokens?: readonly [string, string];
  /** On the expired sign-in screen, another account's token shows a Sign out button with its refusal. */
  offerSignOut?: boolean;
  /** Why submitting is unavailable (offline or a rate limit). While set, the button is unavailable and shows the reason in a tooltip. */
  unavailableReason?: string | null;
  /** Which action the panel serves. It words the message for a GitHub server error. */
  purpose?: SignInPurpose;
  /** The Read project changes setting is on, so `read:project` is a scope to keep. */
  keepProjectScope?: boolean;
};

function refusalText(signedIn: string, attempted: string, offerSignOut: boolean): string {
  return offerSignOut ? otherAccountText(signedIn, attempted) : `The token you used is for ${attempted}, and you're signed in as ${signedIn}. To switch accounts, sign out first.`;
}

function errorText(error: SignInError, offerSignOut: boolean, purpose: SignInPurpose, keepProjectScope: boolean): string {
  switch (error.kind) {
    case 'invalid':
      return "Couldn't sign in with this token. Check that you copied all of it and that it hasn't expired.";
    case 'notClassic':
      return "Use a classic token instead. Fine-grained tokens can't read notifications.";
    case 'sameToken':
      return "This is the token you're already signed in with. Paste a new token.";
    case 'missingScopes':
      return `${MISSING_LEAD} ${error.missing.join(', ')}. ${MISSING_FIX}`;
    case 'extraScopes': {
      const keep = neededScopes(keepProjectScope);
      return `${EXTRA_LEAD} ${error.extra.join(', ')}. ${EXTRA_FIX_START} ${keep.slice(0, -1).join(', ')}, and ${keep[keep.length - 1]} ${EXTRA_FIX_END}`;
    }
    case 'offline':
    case 'rateLimited':
    case 'serverError':
      return describeSignInProblem(error, purpose).text;
    case 'storage':
      return storageText(error.cause);
    case 'otherAccount':
      return refusalText(error.signedIn, error.attempted, offerSignOut);
  }
}

/** A refusal of the token itself belongs to the field. Any other failure belongs to the button. */
function isTokenError(error: SignInError): boolean {
  return error.kind === 'invalid' || error.kind === 'notClassic' || error.kind === 'sameToken' || error.kind === 'missingScopes' || error.kind === 'extraScopes';
}

/** Scopes in code style, comma-separated, with `lastSeparator` before the last one. */
function scopeList(scopes: string[], lastSeparator = ', '): ReactNode {
  return scopes.map((scope, index) => (
    <span key={scope}>
      {index === 0 ? null : index === scopes.length - 1 ? lastSeparator : ', '}
      <code className={styles.code}>{scope}</code>
    </span>
  ));
}

function errorContent(error: SignInError, purpose: SignInPurpose, keepProjectScope: boolean): ReactNode {
  switch (error.kind) {
    case 'missingScopes':
      return (
        <>
          {MISSING_LEAD} {scopeList(error.missing)}. {MISSING_FIX}
        </>
      );
    case 'extraScopes':
      return (
        <>
          {EXTRA_LEAD} {scopeList(error.extra)}. {EXTRA_FIX_START} {scopeList(neededScopes(keepProjectScope), ', and ')} {EXTRA_FIX_END}
        </>
      );
    default:
      return errorText(error, false, purpose, keepProjectScope);
  }
}

function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <Details className={styles.disclosure}>
      <Details.Summary className={styles.summary}>
        <TriangleRightIcon className={styles.caret} />
        {summary}
      </Details.Summary>
      <Stack padding="spacious" gap="condensed" className={styles.well}>
        {children}
      </Stack>
    </Details>
  );
}

export function TokenPanel({ onSubmit, error, busy, submitLabel = 'Sign in', successText, mockTokens, offerSignOut = false, unavailableReason = null, purpose = 'signIn', keepProjectScope = false }: TokenPanelProps) {
  const [token, setToken] = useState('');
  // A new object per success, so a second replacement is announced again.
  const [success, setSuccess] = useState<{ text: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const stepsId = useId();
  const scopeStepsId = useId();
  const moreStepsId = useId();
  const errorId = useId();
  const mockHintId = useId();
  const tokenRef = useRef<HTMLInputElement>(null);
  const tokenError = error && isTokenError(error) ? error : null;
  const submitError = error && !isTokenError(error) ? error : null;

  // A refused token puts focus on the field, which reads the error through its description.
  useEffect(() => {
    if (tokenError) {
      tokenRef.current?.focus();
    }
  }, [tokenError]);

  // Any other failure shows above the button, where focus is not, so it is announced.
  useAnnounceOnShow(submitError ? errorText(submitError, offerSignOut, purpose, keepProjectScope) : null, { key: submitError });
  useAnnounceOnShow(success?.text ?? null, { key: success });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || token === '' || unavailableReason !== null) {
      return;
    }
    setSuccess(null);
    try {
      await onSubmit(token);
      setToken('');
      if (successText) {
        setSuccess({ text: successText });
      }
    } catch {
      // The parent shows the refusal through the `error` prop.
    }
  }

  function handleOpenLink() {
    void openLink(NEW_TOKEN_URL);
  }

  const describedBy = [stepsId, scopeStepsId, moreStepsId, mockTokens ? mockHintId : null, tokenError ? errorId : null].filter(Boolean).join(' ');

  const submitButton = (
    <Button type="submit" variant="primary" loading={busy} aria-disabled={busy || token === '' || unavailableReason !== null}>
      {submitLabel}
    </Button>
  );

  return (
    <Stack as="form" gap="normal" onSubmit={handleSubmit} noValidate>
      <Stack gap="normal">
        <ol id={stepsId} className={styles.steps}>
          <li>
            Go to{' '}
            <Link underline as="button" type="button" onClick={handleOpenLink}>
              GitHub&apos;s classic token page
            </Link>
            .
          </li>
        </ol>
        <Disclosure summary="Why a personal access token?">
          <p className={styles.paragraph}>GitHub&apos;s notifications API accepts only classic personal access tokens, so fine-grained and GitHub App tokens don&apos;t work.</p>
          <p className={styles.paragraph}>
            After you paste your token here, GitThreads stores it in your operating system&apos;s credential storage. Only the part of the app that talks to GitHub can read it, and it sends the token only to GitHub. The app&apos;s UI never reads,
            receives, or shows the token again.
          </p>
        </Disclosure>
        <ol id={scopeStepsId} className={styles.steps} start={2}>
          <li>
            {keepProjectScope ? 'Keep only these four scopes selected:' : 'Keep only these three scopes selected:'}
            <ul className={styles.scopes}>
              <li>
                <code className={styles.code}>notifications</code> to read your inbox.
              </li>
              <li>
                <code className={styles.code}>read:org</code> to see your organizations and teams.
              </li>
              <li>
                <code className={styles.code}>repo</code> to read conversations and check mentions in private repositories, and to delete merged branches.
              </li>
              {keepProjectScope ? (
                <li>
                  <code className={styles.code}>read:project</code> to show project changes in conversations.
                </li>
              ) : null}
            </ul>
          </li>
        </ol>
        <Disclosure summary="Illustration of the required scopes">
          <ScopeIllustration />
        </Disclosure>
        <ol id={moreStepsId} className={styles.steps} start={3}>
          <li>Choose an expiration.</li>
          <li>{SSO_NOTE}</li>
          <li>Paste the token below.</li>
        </ol>
      </Stack>
      {/* Room for a one-line status stays reserved under the field, so the button does not move when it shows. A message above the button takes that room instead. */}
      <FormControl className={tokenError || success || submitError ? undefined : styles.reserveStatus}>
        <FormControl.Label>Personal access token</FormControl.Label>
        <TextInput
          ref={tokenRef}
          block
          monospace
          className={styles.token}
          type={revealed ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          value={token}
          placeholder={mockTokens ? `Use ${mockTokens[0]} or ${mockTokens[1]}` : undefined}
          readOnly={busy}
          aria-describedby={describedBy}
          onChange={(event) => {
            setToken(event.target.value);
            setSuccess(null);
          }}
          trailingAction={<TextInput.Action icon={revealed ? EyeClosedIcon : EyeIcon} aria-label={revealed ? 'Hide token' : 'Show token'} onClick={() => setRevealed((value) => !value)} />}
        />
        {mockTokens ? (
          <VisuallyHidden id={mockHintId}>
            Mock mode: switch between {mockTokens[0]} and {mockTokens[1]}.
          </VisuallyHidden>
        ) : null}
        {tokenError ? (
          <FormControl.Validation variant="error" id={errorId}>
            {errorContent(tokenError, purpose, keepProjectScope)}
          </FormControl.Validation>
        ) : success ? (
          <FormControl.Validation variant="success">{success.text}</FormControl.Validation>
        ) : null}
      </FormControl>
      <BannerSlot>
        {submitError?.kind === 'otherAccount' && offerSignOut ? (
          <OtherAccountBanner signedIn={submitError.signedIn} attempted={submitError.attempted} />
        ) : submitError ? (
          <InlineMessage variant={submitError.kind === 'rateLimited' ? 'warning' : 'critical'}>{errorText(submitError, offerSignOut, purpose, keepProjectScope)}</InlineMessage>
        ) : null}
      </BannerSlot>
      <Stack direction="horizontal" justify="end" gap="none">
        {unavailableReason === null ? submitButton : <Tooltip text={unavailableReason}>{submitButton}</Tooltip>}
      </Stack>
    </Stack>
  );
}
