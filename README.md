<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="GitThreads icon: a dark green bell wrapped in an orange thread, on a mint-to-peach tile">
</p>

<h1 align="center">GitThreads</h1>

<p align="center">
  An unofficial desktop inbox for GitHub notifications, for macOS, Windows, and Linux.
</p>

> [!NOTE]
> GitThreads is still in beta.

## Contents

- [Features](#features)
- [Installation](#installation)
- [Signing in](#signing-in)
- [Privacy and security](#privacy-and-security)
- [Agent access](#agent-access)
  - [Set up](#set-up)
  - [Updating](#updating)
  - [Agent permissions](#agent-permissions)
- [Tech stack](#tech-stack)
- [License](#license)

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Conversations as threads</h3>
      Read a whole issue or pull request in one place.
    </td>
    <td width="50%" valign="top">
      <h3>Need attention</h3>
      Mentions, review requests, and assignments get their own groups. Each shows the exact event that needs you, not the entire thread.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/thread.png" alt="GitThreads showing a merged pull request, &quot;docs: update API documentation #32&quot;. The sidebar lists Inbox, Priority groups, and repositories with unread counts, and the middle column lists notifications. The conversation on the right opens with the description, then an approval by one reviewer, then a review comment with a nested reply that shows a code diff." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/need-attention.png" alt="GitThreads with the Need attention group expanded in the sidebar, showing Mentioned you, Mentioned your team, Review requests, Assigned, Approval requests, and Security alerts, each with a count. Mentioned you is selected. On the right, an open pull request shows only the comment that mentions the user, under the notice &quot;Showing comments that mention you&quot; with a Show all button. Other activity is collapsed behind &quot;Load more&quot; rows." width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>New since you last read</h3>
      An indicator marks where you left off, so you can skip straight to the new comments.
    </td>
    <td width="50%" valign="top">
      <h3>Customizable desktop alerts</h3>
      Turn alerts on or off for each group, such as Mentioned you or Requested your review.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/new-since-last-read.png" alt="GitThreads showing an open issue, &quot;Update documentation for API changes #40&quot;, with its bug report at the top. Further down, a blue &quot;New since you last read&quot; divider separates older events from the newer ones below it: the issue was closed as completed, then reopened." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/desktop-alerts.png" alt="GitThreads Settings showing desktop alerts for the Priority group. Switches turn Bookmarked, Need attention, Your PRs, and Your issues on or off. Need attention has switches for Mentioned you, Mentioned your team, Review requests, Assigned, Approval requests, and Security alerts, and turning it off stops alerts for every group below it." width="100%">
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>Multiple themes</h3>
      Light, dark, and dark dimmed.
      <br><br>
      <img src="docs/images/theme-light.png" alt="GitThreads in the light theme, with white and light gray panes. The sidebar, the thread list, and an open issue titled &quot;Security: Update vulnerable dependencies #71&quot; with its bug report and a reply are all in light colors." width="30%">&nbsp;&nbsp;
      <img src="docs/images/theme-dark.png" alt="GitThreads in the dark theme, with near-black panes. The same sidebar, thread list, and open issue &quot;Security: Update vulnerable dependencies #71&quot; appear in dark colors." width="30%">&nbsp;&nbsp;
      <img src="docs/images/theme-dark-dimmed.png" alt="GitThreads in the dark dimmed theme, with softer blue-gray dark panes. The same sidebar, thread list, and open issue &quot;Security: Update vulnerable dependencies #71&quot; appear in the dimmed dark colors." width="30%">
    </td>
  </tr>
</table>

## Installation

GitThreads needs macOS 26 or later on Apple Silicon, Windows 11, or Linux on Ubuntu 24.04, Debian 13, or a newer system.

Download GitThreads from the latest [release](https://github.com/ForBetterOrWorse/gitthreads/releases/latest#installation) and follow the installation instructions for your system.

## Signing in

GitThreads supports two sign-in methods:

- **Sign in with GitHub.** An OAuth App using the device flow.
- **Classic personal access token.** Needs the `notifications`, `read:org`, and `repo` scopes.

## Privacy and security

- GitThreads talks only to GitHub. It has no server of its own and sends no analytics.
- GitThreads stores your notifications, bookmarks, reminders, and read state on your computer.
- GitThreads keeps your GitHub credential in your operating system's secure storage and sends it only to GitHub.
- GitThreads keeps a diagnostic log on your computer to help fix bugs. It records app events and errors, never your notifications, repositories, or account. It leaves your computer only if you copy it into a bug report. See [what GitThreads records](docs/diagnostic-log.md).

GitThreads acts as you on GitHub, and uses its permissions for:

- `notifications`: read your notifications, and mark them as read or done.
- `repo`: read the conversations behind your notifications, including those in private repositories.
- `read:org`: read your teams, to find comments that mention them.

## Agent access

GitThreads offers an MCP (Model Context Protocol) server, so an AI agent can read your inbox. You don't need to open the app to enable the connection.

### Set up

The server is the GitThreads program started with `--mcp`. Find the program for your system:

| System           | Program                                                             |
| ---------------- | ------------------------------------------------------------------- |
| macOS            | `/Applications/GitThreads.app/Contents/MacOS/GitThreads`            |
| Windows          | `C:\Users\<your user name>\AppData\Local\GitThreads\GitThreads.exe` |
| Linux (`.deb`)   | `/usr/bin/GitThreads`                                               |
| Linux (AppImage) | The AppImage file, wherever you saved it                            |

- **Claude Code:** run the following command, with your program path in place of `<program>`:

  ```bash
  claude mcp add --scope user --transport stdio gitthreads -- <program> --mcp
  ```

  On macOS, for example:

  ```bash
  claude mcp add --scope user --transport stdio gitthreads -- /Applications/GitThreads.app/Contents/MacOS/GitThreads --mcp
  ```

- **Other MCP clients:** add a local (stdio) server that runs `<program> --mcp`.

### Updating

When you install a new version of GitThreads, restart the server in your client to use it (in Claude Code, run `/mcp`).

### Agent permissions

The agent has read-only access. It can't change anything on your computer or on GitHub.

Whatever the agent reads goes to its model provider, so connect only an agent you trust with your notifications.

The agent can't see security advisories, or pull requests in their temporary private forks, because they can describe vulnerabilities that aren't fixed yet. To allow it, open Settings, Permissions and turn on **Let AI agents read security advisories**. This setting covers what the agent reads through the GitThreads server, not files it can open on your computer by itself.

## Tech stack

- [Tauri](https://tauri.app) 2 with a Rust core
- React and TypeScript, built with Vite
- [Primer](https://primer.style) for the UI
  - (If anyone on the Primer team reads this, thank you for the awesome design system and for making it open source. You rock!)
- SQLite for local storage
- GitHub [REST](https://docs.github.com/en/rest) and [GraphQL](https://docs.github.com/en/graphql) APIs

## License

GitThreads is licensed under the [Mozilla Public License 2.0](LICENSE).
