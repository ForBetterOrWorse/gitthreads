import { Banner, Dialog, FormControl, Stack, Text, TextInput } from '@primer/react';
import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { SignOutError } from '../../ipc/bindings/SignOutError';
import { isSignOutError } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { announce } from '../live-region/announce';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import styles from './erase-data-dialog.module.css';

type EraseDataDialogProps = {
  /** The control to focus when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
};

function eraseErrorText(error: SignOutError): string {
  return error.kind === 'credentialAccess' ? "Couldn't erase this account's data. Nothing was erased. Allow access when your computer asks, so GitThreads can remove your saved sign-in." : "Couldn't erase this account's data.";
}

export function EraseDataDialog({ onClose, returnFocusRef }: EraseDataDialogProps) {
  const login = useSessionStore((state) => {
    const account = state.session?.account;
    if (!account) {
      throw new Error('The erase dialog opened without a signed-in account.');
    }
    return account.login;
  });
  const eraseAccountData = useSessionStore((state) => state.eraseAccountData);
  const [error, setError] = useState<SignOutError | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [typedLogin, setTypedLogin] = useState('');
  const [loginProblem, setLoginProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const errorText = error ? eraseErrorText(error) : null;
  useAnnounceOnShow(errorText, { key: error });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (pendingRef.current) {
      return;
    }
    // GitHub usernames ignore case.
    if (typedLogin.toLowerCase() !== login.toLowerCase()) {
      const problem = typedLogin === '' ? 'Enter your username.' : "The username doesn't match.";
      setLoginProblem(problem);
      announce(problem);
      inputRef.current?.focus();
      return;
    }
    pendingRef.current = true;
    setPending(true);
    // The banner stays during a retry; each failure is a new object, so a repeat is announced again.
    eraseAccountData().catch((caught: unknown) => {
      pendingRef.current = false;
      setPending(false);
      setError(isSignOutError(caught) ? { ...caught } : { kind: 'other' });
    });
  }

  return (
    <Dialog
      role="alertdialog"
      title={`Erase ${login}'s data?`}
      width="large"
      initialFocusRef={inputRef}
      returnFocusRef={returnFocusRef}
      onClose={onClose}
      footerButtons={[
        { buttonType: 'default', content: 'Cancel', onClick: onClose },
        { buttonType: 'danger', content: 'Erase account data', type: 'submit', form: formId, loading: pending },
      ]}
    >
      <Stack gap="normal">
        {errorText ? (
          <Banner variant="critical" title="Couldn't erase this account's data" hideTitle>
            <Banner.Description>{errorText}</Banner.Description>
          </Banner>
        ) : null}
        <Text as="p" size="medium" className={styles.line}>
          GitThreads erases this account&apos;s data from this computer, including its inbox and settings, then signs you out. Your notifications on GitHub aren&apos;t affected.
        </Text>
        <Text as="p" size="medium" className={styles.line}>
          To keep a copy of this account&apos;s data, export a backup first.
        </Text>
        <form id={formId} onSubmit={handleSubmit}>
          <FormControl>
            <FormControl.Label>{`To confirm, type "${login}"`}</FormControl.Label>
            <TextInput
              ref={inputRef}
              block
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={typedLogin}
              readOnly={pending}
              onChange={(event) => {
                setTypedLogin(event.target.value);
                setLoginProblem(null);
              }}
            />
            {loginProblem ? <FormControl.Validation variant="error">{loginProblem}</FormControl.Validation> : null}
          </FormControl>
        </form>
      </Stack>
    </Dialog>
  );
}
