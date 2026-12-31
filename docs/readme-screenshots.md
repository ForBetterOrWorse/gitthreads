# README screenshots

How to add or retake a screenshot in `README.md`. The images are taken from the UI in a browser with sample data, so they come out at an exact size and no real account can appear in them.

## When to retake one

- Retake an image when a change is visible on the screen it shows. The sidebar and the thread list are in most of them.
- Retake every image when the change is in a part they all share, such as the sidebar, so the page doesn't mix two versions of the app.

## When a feature earns a place

- Show a feature when it is a reason to choose the app. Leave out a setting, a small convenience, or anything a reader would expect of every inbox.
- Features stay in pairs, and the two in a row share a theme, such as reading or triage. To add one, add its partner too, or replace a feature.
- Each feature has a heading, one or two short sentences, and one image of the full window. The text describes the feature. It doesn't give steps or shortcuts, or repeat what the heading already says. Use the names in `docs/glossary.md`.
- Write alt text that says what the image shows, for a reader who can't see it.

## Images

All of them are in `docs/images/`. The feature images use the dark dimmed theme, because one theme keeps the set small and `themes.png` already shows the others.

| File                      | What it shows                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `themes.png`              | One screen cut diagonally into light, dark dimmed, and dark                                |
| `conversation.png`        | A pull request with its labels, whole conversation, and checks in one view, not scrolled   |
| `new-since-last-read.png` | The "New since you last read" divider in the middle of the conversation                    |
| `need-attention.png`      | Need attention expanded, Mentioned you selected, and a thread open at the mentions         |
| `reminders.png`           | The Reminders list with one due and three upcoming threads                                 |
| `command-palette.png`     | The palette over the inbox, with an owner chosen and a repository name completing in gray  |
| `auto-done.png`           | The Auto-done page with rules that are On and one that is Off                              |
| `sidebar-and-alerts.png`  | Settings with the Sidebar and Desktop alerts groups expanded, and the Priority alerts page |
| `keyboard-shortcuts.png`  | The Keyboard shortcuts page with one key being changed to another action's key             |
| `github-news.png`         | The news screen with its source groups and one post open                                   |
| `github-status.png`       | The status page with one open incident and the services                                    |

## Sample data

`scripts/readme-screenshot-data.js` holds everything the images show. Load it after `scripts/browser-stub.js`. Times are relative to now, so a retake never looks old, except for news posts.

- People, owners, and repositories are made up. Keep names and titles short enough to show in full.
- Avatars are the identicons the mock server makes from a login (`mock-server/src/data/avatar.ts`). The sample data reads them from `window.__avatars`, which `openApp` below fills in. Add a new person or organization to its list.
- The Inbox count equals the sum of the counts under it, so keep security alerts and approval requests read. An unread one counts toward Inbox but toward no repository.
- News posts and the status incident are GitHub's own, copied word for word. A made-up one would spread false news about GitHub. For the same reason, each news post keeps the date GitHub published it.

## Take the images

Start a dev server, or use the one already running (`docs/development/README.md`, "Check the UI in a browser"). Then drive the page from a Node script with Playwright.

Playwright isn't a dependency of this project. Install it with its Chromium browser in a folder outside the repository, and keep the script there. Run the script from the repository root, because it loads the sample data by a path relative to it.

- **Window:** open the page with `browser.newContext({ viewport: { width: 1320, height: 825 }, deviceScaleFactor: 2, colorScheme: 'dark' })`. Leave out any title bar, because the frame adds one.
- **A new browser context for each image,** because opening a thread marks it as read and changes the counts.
- **Location:** save the unframed images in `.playwright-mcp/`, which Git ignores.

This opens the app with the shared settings. `mode` is `light`, `dark`, or `dark_dimmed`. `sidebar` is where the first divider goes, in pixels from the left:

```js
const OWNERS = { 'owner:larkmoor': true, 'owner:quillstone': true, 'owner:rhale': true };

const { mockAvatarUrl } = await import(pathToFileURL(path.resolve('mock-server/src/data/avatar.ts')));
const LOGINS = ['rhale', 'theo-marsh', 'ines-calder', 'jonah-pike', 'lena-orlo', 'larkmoor', 'quillstone'];
const AVATARS = Object.fromEntries(LOGINS.map((login) => [login, mockAvatarUrl(login)]));

async function openApp(page, { mode = 'dark_dimmed', expansion = OWNERS } = {}) {
  await page.addInitScript({ path: 'scripts/browser-stub.js' });
  await page.addInitScript((avatars) => (window.__avatars = avatars), AVATARS);
  await page.addInitScript({ path: 'scripts/readme-screenshot-data.js' });
  await page.goto('http://localhost:1420/');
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

// The thread list stops at its minimum width, which leaves the most room for the conversation.
async function setPanes(page, sidebar = 242) {
  const separators = page.locator('[data-separator]:visible');
  await drag(page, separators.nth(0), sidebar);
  await drag(page, separators.nth(1), 300);
}
```

Then take the steps for each image. To select a list, click its sidebar row by name. To open a thread or a post, click its title in the list.

| File                      | Steps after `openApp`                                                                                                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `themes.png`              | `setPanes`, then open "Dark mode for email digests". Take it once per `mode`                                                                                                                                                                                                             |
| `conversation.png`        | `setPanes`, then open "Show upload progress"                                                                                                                                                                                                                                             |
| `new-since-last-read.png` | `setPanes`, open "Rate limit the export API", then scroll the conversation until the divider is in the middle of its pane                                                                                                                                                                |
| `need-attention.png`      | Open the app with `expansion` set to `{ attention: true, 'owner:larkmoor': true, 'owner:quillstone': false, 'owner:rhale': false }`. `setPanes(page, 274)`, because "Requested your review" and its count don't fit in 242. Select Mentioned you, then open "Paginate the activity feed" |
| `reminders.png`           | `setPanes`, select Reminders, then open "One sidebar for the docs"                                                                                                                                                                                                                       |
| `command-palette.png`     | `setPanes`, open "Show upload progress", press `Meta+k`, type `larkmoor`, and press Tab once it is suggested. Then type `do`, so the rest of `docs` shows in gray                                                                                                                        |
| `auto-done.png`           | Open Settings from the account menu, then select Auto-done                                                                                                                                                                                                                               |
| `sidebar-and-alerts.png`  | Open Settings from the account menu, expand Sidebar and then Desktop alerts, then select Priority under Desktop alerts                                                                                                                                                                   |
| `keyboard-shortcuts.png`  | Open Settings, select Keyboard shortcuts, press the pencil on Unsubscribe, press `Shift+M`, then scroll Keyboard mapping to the top                                                                                                                                                      |
| `github-news.png`         | Open the app with `expansion` set to `{}`. Open GitHub news from the account menu, `setPanes`, then open "Decision models in GitHub Copilot"                                                                                                                                             |
| `github-status.png`       | `setPanes`, run `__stub.showIncident()` in the page, then open GitHub status from the sidebar footer                                                                                                                                                                                     |

Before each shot:

1. Wait for the content. For a pull request, that includes the checks box at the end of the conversation. `need-attention.png` has no checks box, because it shows only the mentions, so wait for the last mention.
2. Move the pointer to the top edge (`page.mouse.move(700, 0)`), so no row shows its hover buttons.
3. Wait about a second for animations to end.

Then save the image with `page.screenshot({ path })`.

## Frame the images

Each image gets a dark macOS window frame with a soft shadow on a transparent background. The frame comes from [shotkit](https://github.com/patlf/shotkit) at commit `aca78248bb76cbe4a5833b77597582c57c8842fc`, which runs on your computer and uploads nothing. Clone it, check out that commit, and read the code before using a newer version. From its folder, frame each image and save it in this repository's `docs/images/`:

```bash
node scripts/shotkit.mjs frame <in.png> --out <out.png> --chrome mac-dark --title GitThreads --bg transparent --shadow soft --pad 56 --radius 12 --scale 2
```

A framed image is 2864 × 1950 pixels.

For `themes.png`, frame the three images first, with `--chrome mac` for the light one, so each keeps the title bar that suits it. Then join them from left to right as light, dark dimmed, and dark. The two cuts cross the middle of the image's height at one third and two thirds of its width. They lean 15 degrees from vertical, with the top to the right, and have no line between the themes. shotkit has no command for this, so use an image editor or a short script that masks the three images.

## Check the result

Open every image at full size, then look at the README on GitHub's light and dark page colors.

- The feature is easy to find at the width the README gives the image.
- No text is cut off, apart from long titles of real news posts.
- Nothing is loading, hovered, or showing a tooltip.
- The feature images all have the same size, so each pair lines up.
- `docs/images/` holds no image that nothing uses.
