# GitHub news and status

The screens that show GitHub's own posts and service status. [Find the section for a change](README.md#find-the-section-for-a-change) names the rules that hold across features.

## GitHub news

The GitHub news screen shows posts from GitHub's changelog and blog, so the user sees a change to GitHub without leaving the inbox. It is separate from notifications: a post is not a thread, and it never raises a desktop alert or counts toward the Inbox number.

A post belongs to one source and has one kind: a type for a changelog post, such as Release, or a section for a blog post, such as Security. Changelog posts also have labels, the product areas they touch. The left pane has All posts, Bookmarked, then a group per source with one list per kind.

- **Both feeds, because the changelog alone leaves out announcements that GitHub publishes only on its blog.** `docs/adr/2026-12-15-github-changelog-feed.md` covers how the app reads a feed.
- **One screen and one list.** Both sources share one set of read flags and one "new posts" label in the account menu.
- **Every list comes from the stored posts,** so a type, label, or section GitHub adds appears without an app release.
- **Labels are a filter, not groups,** because a post has many labels and would show in several places.
- **A blog post's section is the first category in its feed entry.** The blog's other categories are loose tags with case variants of one another, so they would make poor groups.
- **A bookmark keeps a post the user may need again,** such as the notice of a service GitHub is about to shut down. A bookmarked post marked Done leaves every other list and stays in Bookmarked, where it can no longer be marked, only opened or have its bookmark removed.
- **Bookmarked is a list of the news screen, not part of the inbox's Bookmarked,** because a post is not a thread. It shows only while a post is bookmarked, and a user who has it open when the last bookmark goes lands in All posts.
- **A post has no reminder.** A bookmark covers coming back to a post, and a reminder would also need alerts, which news never raises.
- **A post stays until the user marks it Done.** Posts that vanish on a timer would leave a user who checks less than monthly with posts they never saw.
- **A blog video shows as a play box, not a thumbnail.** The blog embeds videos as YouTube links. Loading the thumbnail would add a Google host to the content security policy and tell Google which post the user read.
- **A failed check is quiet** unless no post is stored, because missing news costs the user little.

GitHub's own pages hold every post since each began. The app keeps posts from when the account first checked, reads back only a limited time to fill a gap, and shows media from GitHub's own hosts only.

Known gaps:

- Embeds other than video do not show, and a YouTube video opens in the browser.
- No setting hides one source.
- A video may not play on Linux without the system's codecs, or on Windows when the file is `.mov`.
- A post edited on GitHub updates in the app only while it is on its feed's newest page.
- A change to a feed's format stops new posts from that source until the app is updated. Saved posts stay.

## GitHub status

GitHub status shows GitHub's own service status inside the app, so when the inbox stops updating the user can see whether GitHub is the cause without opening githubstatus.com. A footer button shows the overall state and opens a page with the open incidents and every service's state.

- **The overall state is the worst of GitHub's own indicator, each open incident, and each service.** The incidents count because GitHub's indicator can stay normal while an incident is open (observed 2026-12-17). Without a recent good check, the state is unknown.
- **Status explains a failure and never changes a retry** (`docs/adr/2026-12-17-github-status-page.md`).
- **The outage banner shows only for an outage in a service the app needs:** API Requests, Issues, or Pull Requests. An incident that names no service could be about anything, so it changes only the footer icon and the page. Guessing the service from an incident's title would sometimes warn about an outage that doesn't affect the app.
- **The outage banner is a warning, not an error.** The inbox stays readable during an outage, and a red banner would outrank the failure it explains.
- **State icons, not the GitHub logo.** GitHub's logo rules forbid modifying the logo or adding design elements to it, so a badge on it is out.
- **No dot on the account avatar for an outage.** That dot already means a new version is ready.

Unlike githubstatus.com, the app shows no upcoming maintenance and no uptime history. The site doesn't publish the history as JSON (observed 2026-12-17).

Known gaps:

- GitHub often posts an incident many minutes after errors start (observed 2026-12-17), so a failing sync can go unexplained until GitHub posts one.
- An incident that names no service never raises the banner, even when it affects the inbox. 14 of GitHub's last 50 incidents named no service (observed 2026-12-17).
- The services the app needs are fixed in code by GitHub's component ids. If GitHub rebuilds its status page and the ids change, the banner stops showing.
