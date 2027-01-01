# README screenshots

How to add or retake a screenshot in `README.md`. The images are taken from the UI in a browser with sample data, so they come out at an exact size and no real account can appear in them.

## When to retake one

- Retake an image when a change is visible on the screen it shows. The sidebar and the thread list are in most of them.
- Retake every image when the change is in a part they all share, such as the sidebar, so the page doesn't mix two versions of the app.

## When a feature earns a place

- Show a feature when it is a reason to choose the app. Leave out a setting, a small convenience, or anything a reader would expect of every inbox.
- Features stay in pairs, and the two in a row share a theme, such as reading or triage. To add one, add its partner too, or replace a feature.
- Each feature has a heading, one or two short sentences, and one image of the full window. The text describes the feature. It doesn't give steps or shortcuts, or repeat what the heading already says. Use the names in the glossary, such as those in [Inbox structure](glossary.md#inbox-structure).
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
- Avatars are the identicons the mock server makes from a login (`mock-server/src/data/avatar.ts`). Add a new person or organization to `LOGINS` in the capture config.
- The Inbox count equals the sum of the counts under it, so keep security alerts and approval requests read. An unread one counts toward Inbox but toward no repository.
- News posts and the status incident are GitHub's own, copied word for word. A made-up one would spread false news about GitHub. For the same reason, each news post keeps the date GitHub published it.

## Take the images

`scripts/readme-screenshots/capture.config.mjs` holds the window size, the sample data setup, and the steps for every image. When a step stops matching the app, or an image is added, change the config.

1. Start a dev server, or use the one already running ([Check the UI in a browser](development/README.md#check-the-ui-in-a-browser)).
2. Run the config from the repository root with a script that drives Playwright. Playwright isn't a dependency of this project, so the script lives outside the repository. For each screen it opens `url` in a new browser context with the config's size, scale, and color scheme, calls `open(page)`, and saves `<name>.png` in `output`, which Git ignores. A new context matters because opening a thread marks it as read and changes the counts.
3. Take only the images that need it. `themes.png` is the one image made from several screens, the ones named `themes-`.

## Frame the images

Each image gets a dark macOS window frame with a soft shadow on a transparent background. The frame comes from [shotkit](https://github.com/patlf/shotkit) at commit `aca78248bb76cbe4a5833b77597582c57c8842fc`, which runs on your computer and uploads nothing. Read the code before using a newer version. Any tool that wraps it works with the same style:

```bash
node scripts/shotkit.mjs frame <in.png> --out <out.png> --chrome mac-dark --title GitThreads --bg transparent --shadow soft --pad 56 --radius 12 --scale 2
```

A framed image is 2864 × 1950 pixels.

For `themes.png`, frame the three images first, with `--chrome mac` for the light one. Then join them from left to right as light, dark dimmed, and dark. The two cuts cross the middle of the image's height at one third and two thirds of its width, lean 15 degrees from vertical with the top to the right, and have no line between the themes.

## Check the result

Open every new image at full size before it replaces the old one in `docs/images/`. Then look at the README on GitHub's light and dark page colors.

- The feature is easy to find at the width the README gives the image.
- No text is cut off, apart from long titles of real news posts.
- Nothing is loading, hovered, or showing a tooltip.
- The feature images all have the same size, so each pair lines up.
- `docs/images/` holds no image that nothing uses.
