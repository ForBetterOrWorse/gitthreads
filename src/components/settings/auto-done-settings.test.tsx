import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoDoneBot } from '../../ipc/bindings/AutoDoneBot';
import type { AutoDoneRule } from '../../ipc/bindings/AutoDoneRule';
import type { AutoDoneSetting } from '../../ipc/bindings/AutoDoneSetting';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { AutoDoneSettings } from './auto-done-settings';

const RULES: AutoDoneRule[] = [
  'your-pr-merged',
  'your-pr-closed',
  'your-issue-closed',
  'other-pr-opened',
  'other-pr-merged',
  'other-pr-closed',
  'other-issue-opened',
  'other-issue-closed',
  'bot-pr-opened',
  'bot-pr-merged',
  'bot-pr-closed',
  'bot-issue-opened',
  'bot-issue-closed',
];
const BOT_RULES = RULES.filter((rule) => rule.startsWith('bot-'));

describe('AutoDoneSettings', () => {
  let stored: AutoDoneSetting[];
  let saved: { rule: string; enabled: boolean }[];

  beforeEach(() => {
    saved = [];
    stored = RULES.map((rule) => ({ rule, enabled: false }));
    installTauriMocks({
      get_auto_done_rules: () => stored,
      get_auto_done_bots: () => [],
      known_bots: () => [],
      set_auto_done_rule: (args) => {
        saved.push(args);
      },
    });
  });

  it.each([
    { page: 'you', rule: 'your-pr-merged', name: 'Opened by you Pull requests merged' },
    { page: 'you', rule: 'your-pr-closed', name: 'Opened by you Pull requests closed' },
    { page: 'you', rule: 'your-issue-closed', name: 'Opened by you Issues closed' },
    { page: 'people', rule: 'other-pr-merged', name: 'Opened by other people Pull requests merged' },
    { page: 'people', rule: 'other-pr-closed', name: 'Opened by other people Pull requests closed' },
    { page: 'people', rule: 'other-issue-closed', name: 'Opened by other people Issues closed' },
  ] as const)('should save $rule as on and show its switch checked', async ({ page, rule, name }) => {
    const user = userEvent.setup();
    render(<AutoDoneSettings page={page} />);

    const toggle = await screen.findByRole('button', { name });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(saved).toEqual([{ rule, enabled: true }]);
  });

  it('should save a switch that is on as off', async () => {
    stored = RULES.map((rule) => ({ rule, enabled: rule === 'other-pr-closed' }));
    const user = userEvent.setup();
    render(<AutoDoneSettings page="people" />);

    const toggle = await screen.findByRole('button', { name: 'Opened by other people Pull requests closed' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'));
    expect(saved).toEqual([{ rule: 'other-pr-closed', enabled: false }]);
  });

  it('should show a message under a switch that fails to save, keep the switch as it was, and clear the message after a later save works', async () => {
    let failing = true;
    installTauriMocks({
      get_auto_done_rules: () => stored,
      get_auto_done_bots: () => [],
      known_bots: () => [],
      set_auto_done_rule: (args) => {
        if (failing) {
          throw new Error('disk full');
        }
        saved.push(args);
      },
    });
    const user = userEvent.setup();
    render(<AutoDoneSettings page="you" />);

    const toggle = await screen.findByRole('button', { name: 'Opened by you Pull requests closed' });
    await user.click(toggle);

    const message = await screen.findByText(SETTING_SAVE_FAILED);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining(SETTING_SAVE_FAILED));
    expect(screen.getAllByText(SETTING_SAVE_FAILED)).toHaveLength(1);

    failing = false;
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(message).not.toBeInTheDocument();
    expect(saved).toEqual([{ rule: 'your-pr-closed', enabled: true }]);
  });

  describe('Add custom rule', () => {
    let lookups: { login: string; resolve: (result: BotLookup) => void }[];
    let bots: AutoDoneBot[];

    function installBotMocks(known: string[]) {
      installTauriMocks({
        get_auto_done_rules: () => stored,
        get_auto_done_bots: () => bots,
        known_bots: () => known.map((login) => ({ login, avatarUrl: '' })),
        look_up_bot: ({ login }) => {
          lookups.push({ login, resolve: () => undefined });
          return new Promise<BotLookup>((resolve) => {
            lookups[lookups.length - 1].resolve = resolve;
          });
        },
        remove_auto_done_bot: ({ login }) => {
          bots = bots.filter((bot) => bot.login !== login);
        },
        add_auto_done_bot: ({ login }) => {
          bots = [{ login, rules: BOT_RULES.map((rule) => ({ rule, enabled: rule === 'bot-pr-closed' })) }];
        },
      });
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      lookups = [];
      bots = [];
      installBotMocks([]);
    });

    afterEach(() => {
      setAnnouncer(null);
      vi.useRealTimers();
    });

    function setup() {
      return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    }

    async function openField(user: ReturnType<typeof setup>) {
      await user.click(await screen.findByRole('button', { name: 'Add custom rule' }));
      return screen.findByRole('combobox', { name: 'Bot name' });
    }

    it('should still offer to add a name that GitHub could not check', async () => {
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      await user.type(await openField(user), 'renovate');
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() => expect(lookups).toHaveLength(1));
      lookups[0].resolve({ kind: 'unavailable' });

      expect(await screen.findByText("Couldn't check this name on GitHub.")).toBeInTheDocument();
      await user.click(screen.getByRole('option', { name: "Add 'renovate'" }));

      expect(await screen.findByRole('heading', { name: 'renovate' })).toBeInTheDocument();
    });

    it('should ignore a lookup result that arrives after the text changed', async () => {
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      const input = await openField(user);
      await user.type(input, 'a');
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() => expect(lookups).toHaveLength(1));
      await user.type(input, 'b');
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() => expect(lookups).toHaveLength(2));

      lookups[1].resolve({ kind: 'notFound' });
      expect(await screen.findByText("No bot named 'ab' on GitHub.")).toBeInTheDocument();
      lookups[0].resolve({ kind: 'found', login: 'a', avatarUrl: 'data:image/svg+xml,a' });

      await waitFor(() => expect(screen.queryByRole('option', { name: 'a' })).not.toBeInTheDocument());
      expect(screen.getByText("No bot named 'ab' on GitHub.")).toBeInTheDocument();
    });

    it("should start a new bot's section with the Default switches", async () => {
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      await user.type(await openField(user), 'Renovate[bot]');
      await user.click(await screen.findByRole('option', { name: "Add 'renovate'" }));

      expect(await screen.findByRole('button', { name: 'renovate Pull requests closed' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'renovate Pull requests merged' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByRole('combobox', { name: 'Bot name' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add custom rule' })).toHaveFocus();
      expect(screen.getByText('Added')).toBeInTheDocument();
    });

    it('should offer a found bot as the only row, and add it when chosen', async () => {
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      await user.type(await openField(user), 'renovate');
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() => expect(lookups).toHaveLength(1));
      lookups[0].resolve({ kind: 'found', login: 'renovate', avatarUrl: 'data:image/svg+xml,r' });

      const row = await screen.findByRole('option', { name: 'renovate' });
      expect(screen.getAllByRole('option')).toHaveLength(1);
      await user.click(row);

      expect(await screen.findByRole('heading', { name: 'renovate' })).toBeInTheDocument();
    });

    it('should leave typed text as typed instead of completing it into a suggested bot', async () => {
      installBotMocks(['github-actions']);
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      const input = await openField(user);
      await user.type(input, 'g');

      expect(await screen.findByRole('option', { name: 'github-actions' })).toBeInTheDocument();
      expect(input).toHaveValue('g');
    });

    it('should not say a typed name is missing while the menu suggests a known bot that starts with it', async () => {
      installBotMocks(['renovate']);
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      await user.type(await openField(user), 'reno');
      await vi.advanceTimersByTimeAsync(400);
      await waitFor(() => expect(lookups).toHaveLength(1));
      lookups[0].resolve({ kind: 'notFound' });

      expect(await screen.findByRole('option', { name: 'renovate' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: "Add 'reno'" })).toBeInTheDocument();
      expect(screen.queryByText("No bot named 'reno' on GitHub.")).not.toBeInTheDocument();
    });

    it('should say under the field that a typed bot is already added, and offer no Add', async () => {
      bots = [{ login: 'renovate', rules: BOT_RULES.map((rule) => ({ rule, enabled: false })) }];
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      const input = await openField(user);
      await user.type(input, 'Renovate[bot]');
      await vi.advanceTimersByTimeAsync(1000);

      expect(input).toHaveAccessibleDescription('renovate is already added.');
      expect(screen.queryByRole('option')).not.toBeInTheDocument();
      expect(lookups).toHaveLength(0);
    });

    it('should show and announce a success banner when a bot is removed', async () => {
      bots = [{ login: 'renovate', rules: BOT_RULES.map((rule) => ({ rule, enabled: false })) }];
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      const spoken: string[] = [];
      setAnnouncer((message) => spoken.push(message));
      await user.click(await screen.findByRole('button', { name: 'Remove renovate' }));

      expect(await screen.findByText('Removed renovate.')).toBeInTheDocument();
      expect(spoken).toEqual(['Removed renovate.']);
    });

    it('should explain an invalid name to screen readers, offer no Add, and skip the lookup', async () => {
      const user = setup();
      render(<AutoDoneSettings page="bots" />);

      const spoken: string[] = [];
      setAnnouncer((message) => spoken.push(message));
      const input = await openField(user);
      await user.type(input, 'github_actions');
      await vi.advanceTimersByTimeAsync(1000);

      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription('Use only letters, numbers, and hyphens.');
      expect(screen.queryByRole('option', { name: /^Add/ })).not.toBeInTheDocument();
      expect(lookups).toHaveLength(0);
      expect(spoken).toEqual(['Use only letters, numbers, and hyphens.']);
    });
  });
});
