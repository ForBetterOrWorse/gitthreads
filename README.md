<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="GitThreads icon: a dark green bell wrapped in an orange thread, on a mint-to-peach tile">
</p>

<h1 align="center">GitThreads</h1>

<p align="center">
  An unofficial desktop inbox for GitHub notifications, for macOS, Windows, and Linux.
</p>

> [!NOTE]
> GitThreads is still in beta.

<p align="center">
  <img src="docs/images/themes.png" alt="One GitThreads window cut diagonally into three themes: light on the left, dark dimmed in the middle, and dark on the right. The sidebar lists Inbox, Priority groups, and repositories with unread counts, the middle column lists threads, and the pull request &quot;Dark mode for email digests #471&quot; is open on the right." width="100%">
</p>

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
      Read a whole issue or pull request in one place, with its reviews and checks.
    </td>
    <td width="50%" valign="top">
      <h3>New since you last read</h3>
      A divider marks where you left off, so you can skip straight to the new activity.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/conversation.png" alt="GitThreads showing an open pull request, &quot;Show upload progress #482&quot;, with the labels enhancement and frontend. The conversation has the description, an approval, a comment, and a box that says &quot;All checks have passed&quot; above four successful checks." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/new-since-last-read.png" alt="GitThreads showing the pull request &quot;Rate limit the export API #318&quot;. A blue &quot;New since you last read&quot; divider crosses the middle of the conversation. Above it are older commits and reviews. Below it are a new commit, a comment, and an approval." width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Need attention</h3>
      Mentions, review requests, and assignments get their own groups. Each shows the exact event that needs you.
    </td>
    <td width="50%" valign="top">
      <h3>Reminders</h3>
      Set a reminder on a thread.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/need-attention.png" alt="GitThreads with Need attention expanded in the sidebar, showing Mentioned you, Mentioned your team, Requested your review, Assigned you, Approval requests, and Security alerts. Mentioned you is selected. The open pull request shows only the two comments that mention the user, under the notice &quot;Showing comments that mention you&quot; with a Show all button." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/reminders.png" alt="GitThreads with the Reminders list open. The first thread says &quot;Reminder due&quot;. The three below it show when their reminders are due, such as &quot;Tomorrow, 10:00 AM&quot;. The second thread, a pull request, is open on the right." width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Command palette</h3>
      Find any thread by its title or number, and narrow the search to an owner or a repository.
    </td>
    <td width="50%" valign="top">
      <h3>Auto-done</h3>
      Write rules that mark issues and pull requests as done for you.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/command-palette.png" alt="The command palette open over the GitThreads inbox, searching inside the owner larkmoor. &quot;do&quot; is typed in the search field, and the rest of the repository name &quot;docs&quot; is suggested in gray. Below are the larkmoor/docs repository, three matching threads, one of them marked Done, and a link to search on GitHub." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/auto-done.png" alt="GitThreads Settings on the Auto-done page, with a list of rules such as &quot;Author is Any bot, type is pull request, and status is merged or closed&quot;. Each rule has an On or Off switch, and an Add rule button sits below the list." width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Sidebar and desktop alerts</h3>
      Choose what the sidebar shows, and which groups send a desktop alert.
    </td>
    <td width="50%" valign="top">
      <h3>Keyboard shortcuts</h3>
      Change the key for any action to match the way you work.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/sidebar-and-alerts.png" alt="GitThreads Settings with the Sidebar and Desktop alerts groups expanded in the menu. The Desktop alerts page for Priority is open, with switches for Your PRs, Your issues, Need attention, and each group in Need attention. Requested team review is off, and the rest are on." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/keyboard-shortcuts.png" alt="GitThreads Settings on the Keyboard shortcuts page. Actions are listed with their keys. Unsubscribe is being changed to Shift+M, and a warning says that Subscribe uses this shortcut and gets M instead if saved." width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>GitHub news</h3>
      Read posts from GitHub's changelog and blog without leaving the app.
    </td>
    <td width="50%" valign="top">
      <h3>GitHub status</h3>
      See open incidents and the state of each GitHub service.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/github-news.png" alt="The GitHub news screen. The left pane groups posts under Changelog and Blog, the middle column lists posts by date, and a changelog post titled &quot;Decision models in GitHub Copilot&quot; is open on the right." width="100%">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/github-status.png" alt="The GitHub status page with one open incident, &quot;Delays in Actions runner group updates&quot;, and its three updates. Below it, a list of services shows Actions with degraded performance and the others as operational." width="100%">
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

## Tech stack

- [Tauri](https://tauri.app) 2 with a Rust core
- React and TypeScript, built with Vite
- [Primer](https://primer.style) for the UI
  - (If anyone on the Primer team reads this, thank you for the awesome design system and for making it open source. You rock!)
- SQLite for local storage
- GitHub [REST](https://docs.github.com/en/rest) and [GraphQL](https://docs.github.com/en/graphql) APIs

## License

GitThreads is licensed under the [Mozilla Public License 2.0](LICENSE).
