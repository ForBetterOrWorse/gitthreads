// The window, sample data, and steps for every screenshot in the README. Run from the repository root.
// A capture script opens `url` in a new browser context for each screen, calls `open`, and saves `<name>.png` in `output`.
import { mockAvatarUrl } from '../../mock-server/src/data/avatar.ts';

const LOGINS = ['rhale', 'theo-marsh', 'ines-calder', 'jonah-pike', 'lena-orlo', 'larkmoor', 'quillstone'];
const AVATARS = Object.fromEntries(LOGINS.map((login) => [login, mockAvatarUrl(login)]));
const OWNERS = { 'owner:larkmoor': true, 'owner:quillstone': true, 'owner:rhale': true };
const MENTIONS_ONLY = { attention: true, 'owner:larkmoor': true, 'owner:quillstone': false, 'owner:rhale': false };

async function openApp(page, { mode = 'dark_dimmed', expansion = OWNERS } = {}) {
  await page.addInitScript({ path: 'scripts/browser-stub.js' });
  await page.addInitScript((avatars) => (window.__avatars = avatars), AVATARS);
  await page.addInitScript({ path: 'scripts/readme-screenshot-data.js' });
  await page.evaluate(
    ([colorMode, rows]) => {
      localStorage.setItem('gitthreads:color-mode', colorMode);
      localStorage.setItem('gitthreads:sidebar-expansion', JSON.stringify(rows));
    },
    [mode, expansion]
  );
  await page.reload();
  await page.getByRole('grid').first().waitFor();
}

async function drag(page, separator, x) {
  const box = await separator.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 20 });
  await page.mouse.up();
}

/** `sidebar` is its width. The thread list stops at its minimum width, which leaves the most room for the conversation. */
async function setPanes(page, sidebar = 242) {
  const separators = page.locator('[data-separator]:visible');
  await drag(page, separators.nth(0), sidebar);
  await drag(page, separators.nth(1), 300);
}

const openItem = (page, title) => page.getByRole('grid').getByText(title, { exact: true }).click();
const checksBox = (page) => page.getByText('All checks have passed').waitFor();

async function openFromAccountMenu(page, item) {
  await page.getByRole('button', { name: 'rhale', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function openSettings(page, ...sections) {
  await openFromAccountMenu(page, 'Settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  for (const section of sections) {
    await nav.getByRole('treeitem', { name: section, exact: true }).click();
  }
}

/** Ends every screen with no row hovered and no animation running. */
const screen = (name, title, open) => ({
  name,
  title,
  open: async (page) => {
    await open(page);
    await page.mouse.move(700, 0);
    await page.waitForTimeout(1000);
  },
});

const themeScreen = (name, mode) =>
  screen(name, `Themes, ${mode}`, async (page) => {
    await openApp(page, { mode });
    await setPanes(page);
    await openItem(page, 'Dark mode for email digests');
    await checksBox(page);
  });

export default {
  url: 'http://localhost:1420/',
  output: '.playwright-mcp/readme',
  sizes: { window: [1320, 825] },
  scale: 2,
  themes: ['dark'],
  screens: [
    themeScreen('themes-light', 'light'),
    themeScreen('themes-dimmed', 'dark_dimmed'),
    themeScreen('themes-dark', 'dark'),
    screen('conversation', 'Conversation', async (page) => {
      await openApp(page);
      await setPanes(page);
      await openItem(page, 'Show upload progress');
      await checksBox(page);
    }),
    screen('new-since-last-read', 'New since you last read', async (page) => {
      await openApp(page);
      await setPanes(page);
      await openItem(page, 'Rate limit the export API');
      await checksBox(page);
      await page.getByRole('separator', { name: 'New since you last read' }).evaluate((divider) => divider.scrollIntoView({ block: 'center' }));
    }),
    screen('need-attention', 'Need attention', async (page) => {
      await openApp(page, { expansion: MENTIONS_ONLY });
      // "Requested your review" and its count don't fit in the usual width.
      await setPanes(page, 274);
      await page.getByRole('treeitem', { name: /^Mentioned you,/ }).click();
      await openItem(page, 'Paginate the activity feed');
      await page.getByText('Showing comments that mention you').waitFor();
    }),
    screen('reminders', 'Reminders', async (page) => {
      await openApp(page);
      await setPanes(page);
      await page.getByRole('treeitem', { name: /^Reminders/ }).click();
      await openItem(page, 'One sidebar for the docs');
      await checksBox(page);
    }),
    screen('command-palette', 'Command palette', async (page) => {
      await openApp(page);
      await setPanes(page);
      await openItem(page, 'Show upload progress');
      await checksBox(page);
      await page.keyboard.press('Meta+k');
      await page.getByRole('combobox').pressSequentially('larkmoor');
      await page.getByRole('option', { name: 'larkmoor, owner' }).waitFor();
      await page.keyboard.press('Tab');
      // The rest of "docs" shows in gray.
      await page.getByRole('combobox', { name: 'Search in larkmoor' }).pressSequentially('do');
      await page.getByRole('option', { name: 'larkmoor/docs, repository' }).waitFor();
    }),
    screen('auto-done', 'Auto-done', async (page) => {
      await openApp(page);
      await openSettings(page, 'Auto-done');
      await page.getByRole('button', { name: 'Add rule' }).waitFor();
    }),
    screen('sidebar-and-alerts', 'Sidebar and alerts', async (page) => {
      await openApp(page);
      await openSettings(page, 'Sidebar', 'Desktop alerts');
      await page.getByRole('treeitem', { name: 'Desktop alerts' }).getByRole('treeitem', { name: 'Priority' }).click();
    }),
    screen('keyboard-shortcuts', 'Keyboard shortcuts', async (page) => {
      await openApp(page);
      await openSettings(page, 'Keyboard shortcuts');
      await page.getByRole('button', { name: 'Change shortcut for Unsubscribe' }).click();
      await page.keyboard.press('Shift+M');
      await page.getByRole('heading', { name: 'Keyboard mapping' }).evaluate((heading) => {
        heading.style.scrollMarginBlockStart = '24px';
        heading.scrollIntoView({ block: 'start' });
      });
    }),
    screen('github-news', 'GitHub news', async (page) => {
      await openApp(page, { expansion: {} });
      await openFromAccountMenu(page, 'GitHub news');
      await setPanes(page);
      await openItem(page, 'Decision models in GitHub Copilot');
    }),
    screen('github-status', 'GitHub status', async (page) => {
      await openApp(page);
      await setPanes(page);
      await page.evaluate(() => window.__stub.showIncident());
      await page.getByRole('button', { name: 'GitHub status' }).click();
      await page.getByText('Delays in Actions runner group updates', { exact: true }).waitFor();
    }),
  ],
};
