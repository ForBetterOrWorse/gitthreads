import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportResult } from '../../ipc/bindings/ExportResult';
import type { ImportOutcome } from '../../ipc/bindings/ImportOutcome';
import { type CommandTableImpl, installTauriMocks } from '../../test/tauri-mocks';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { setAnnouncer } from '../live-region/announce';
import { DataSettings } from './data-settings';

const SAVED: ExportResult = { kind: 'saved' };
const preferences = { colorMode: 'dark', singleKeyShortcuts: true, sidebarRows: null, shortcutKeys: null, zoom: null } as const;
const IMPORTED: ImportOutcome = { kind: 'imported', summary: { preferences } };

function fail(error: unknown): () => never {
  return () => {
    throw error;
  };
}

async function click(name: string) {
  await userEvent.setup().click(screen.getByRole('button', { name }));
}

describe('DataSettings', () => {
  const messages: string[] = [];

  beforeEach(() => {
    messages.length = 0;
    setAnnouncer((message) => messages.push(message));
    usePreferencesStore.setState({ colorMode: 'auto', singleKeyShortcuts: false, sidebarRows: {}, shortcutKeys: {}, zoom: 100 });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  it('should send the current preferences when exporting', async () => {
    usePreferencesStore.setState({ colorMode: 'dark_dimmed', singleKeyShortcuts: true, shortcutKeys: { done: 'g e' }, zoom: 125 });
    const exportData = vi.fn(() => SAVED);
    installTauriMocks({ export_data: exportData });
    render(<DataSettings />);

    await click('Export');

    await waitFor(() => expect(exportData).toHaveBeenCalledWith({ preferences: { colorMode: 'dark_dimmed', singleKeyShortcuts: true, sidebarRows: {}, shortcutKeys: { done: 'g e' }, zoom: 125 } }));
  });

  it.each<[string, Partial<CommandTableImpl>, string, string]>([
    ['a saved export', { export_data: () => SAVED }, 'Export', 'Backup saved.'],
    ['an import', { import_data: () => IMPORTED }, 'Import', 'Backup imported.'],
    ['an import of a backup made for another account', { import_data: fail({ kind: 'otherAccount', signedIn: 'octocat' }) }, 'Import', "Couldn't import because this backup isn't for octocat. Pick a backup you exported from octocat."],
    ['an export with a full disk', { export_data: fail({ kind: 'diskFull' }) }, 'Export', "Couldn't save the backup because the disk is full. Free up some space, then export again."],
    ['an export to a folder without access', { export_data: fail({ kind: 'noAccess' }) }, 'Export', "Couldn't save the backup because GitThreads can't save files to that folder. Pick a different folder and export again."],
    ['an export that fails otherwise', { export_data: fail({ kind: 'other' }) }, 'Export', "Couldn't save the backup because something went wrong. Try exporting again."],
    ['an export that fails without a typed error', { export_data: fail('ipc failed') }, 'Export', "Couldn't save the backup because something went wrong. Try exporting again."],
    ['an import of a file that is not a backup', { import_data: fail({ kind: 'notABackup' }) }, 'Import', "Couldn't import because that file isn't a GitThreads backup. Pick a file you exported from GitThreads."],
    ['an import of a backup from a newer version', { import_data: fail({ kind: 'tooNew' }) }, 'Import', "Couldn't import because a newer version of GitThreads made this backup. Update GitThreads, then import it again."],
    ['an import of a damaged backup', { import_data: fail({ kind: 'damaged' }) }, 'Import', "Couldn't import because the backup file is damaged. Your current data is unchanged."],
    ['an import that fails otherwise', { import_data: fail({ kind: 'other' }) }, 'Import', "Couldn't import because something went wrong. Your current data is unchanged. Try importing again."],
    ['an import that fails without a typed error', { import_data: fail('ipc failed') }, 'Import', "Couldn't import because something went wrong. Your current data is unchanged. Try importing again."],
  ])('should show and announce the message for %s', async (_name, handlers, button, text) => {
    installTauriMocks(handlers);
    render(<DataSettings />);

    await click(button);

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(messages).toEqual([text]);
    expect(screen.getByRole('button', { name: button })).toHaveFocus();
  });

  it('should replace the previous message with the next result', async () => {
    installTauriMocks({ export_data: () => SAVED, import_data: fail({ kind: 'damaged' }) });
    render(<DataSettings />);

    await click('Export');
    expect(await screen.findByText('Backup saved.')).toBeInTheDocument();
    await click('Import');

    expect(await screen.findByText("Couldn't import because the backup file is damaged. Your current data is unchanged.")).toBeInTheDocument();
    expect(screen.queryByText('Backup saved.')).not.toBeInTheDocument();
  });

  it('should show nothing when a dialog is cancelled and keep an earlier message', async () => {
    const outcomes: ExportResult[] = [SAVED, { kind: 'cancelled' }];
    installTauriMocks({ export_data: () => outcomes.shift() ?? { kind: 'cancelled' }, import_data: () => ({ kind: 'cancelled' }) });
    render(<DataSettings />);

    await click('Import');
    expect(screen.queryByText(/Backup/)).not.toBeInTheDocument();
    await click('Export');
    expect(await screen.findByText('Backup saved.')).toBeInTheDocument();
    await click('Export');
    await click('Import');

    expect(screen.getByText('Backup saved.')).toBeInTheDocument();
    expect(messages).toEqual(['Backup saved.']);
  });

  it('should apply the backup theme and keyboard shortcuts setting when importing', async () => {
    installTauriMocks({ import_data: () => IMPORTED });
    render(<DataSettings />);

    await click('Import');

    expect(await screen.findByText('Backup imported.')).toBeInTheDocument();
    expect(usePreferencesStore.getState()).toMatchObject({ colorMode: 'dark', singleKeyShortcuts: true });
  });

  it('should replace the sidebar choices from a backup that has them and keep them when it has none', async () => {
    usePreferencesStore.setState({ sidebarRows: { 'owner:mock-org': false } });
    installTauriMocks({ import_data: () => ({ kind: 'imported', summary: { preferences: { ...preferences, sidebarRows: { 'repo:mock-org/frontend': false } } } }) });
    render(<DataSettings />);
    await click('Import');
    await screen.findByText('Backup imported.');
    expect(usePreferencesStore.getState().sidebarRows).toEqual({ 'repo:mock-org/frontend': false });

    installTauriMocks({ import_data: () => IMPORTED });
    await click('Import');
    await waitFor(() => expect(usePreferencesStore.getState().colorMode).toBe('dark'));
    expect(usePreferencesStore.getState().sidebarRows).toEqual({ 'repo:mock-org/frontend': false });
  });

  it.each([
    ['take the zoom level of a backup', 125, 125],
    ['keep the current zoom level when a backup has none', null, 110],
    ['keep the current zoom level when a backup has one the app does not offer', 5000, 110],
  ])('should %s', async (_name, imported, expected) => {
    usePreferencesStore.setState({ zoom: 110 });
    installTauriMocks({ import_data: () => ({ kind: 'imported', summary: { preferences: { ...preferences, zoom: imported } } }) });
    render(<DataSettings />);

    await click('Import');

    await screen.findByText('Backup imported.');
    expect(usePreferencesStore.getState().zoom).toBe(expected);
  });

  it('should replace the keyboard shortcuts from a backup that has them and keep them when it has none', async () => {
    usePreferencesStore.setState({ shortcutKeys: { done: 'g e' } });
    installTauriMocks({ import_data: () => ({ kind: 'imported', summary: { preferences: { ...preferences, shortcutKeys: { read: 'j' } } } }) });
    render(<DataSettings />);
    await click('Import');
    await screen.findByText('Backup imported.');
    expect(usePreferencesStore.getState().shortcutKeys).toEqual({ read: 'j' });

    installTauriMocks({ import_data: () => IMPORTED });
    await click('Import');
    await waitFor(() => expect(usePreferencesStore.getState().colorMode).toBe('dark'));
    expect(usePreferencesStore.getState().shortcutKeys).toEqual({ read: 'j' });
  });

  it('should open the erase dialog from the danger zone, erase nothing on Cancel, and return focus to the button', async () => {
    const erase = vi.fn();
    installTauriMocks({ erase_account_data: erase });
    render(<DataSettings />);

    // WebKit doesn't focus a button on click, so the press must not move focus here either.
    fireEvent.click(screen.getByRole('button', { name: 'Erase account data' }));
    expect(await screen.findByRole('alertdialog', { name: "Erase octocat's data?" })).toBeInTheDocument();
    await click('Cancel');

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(erase).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Erase account data' })).toHaveFocus());
  });
});
