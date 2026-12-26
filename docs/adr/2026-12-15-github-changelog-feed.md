---
date: 2026-12-15
status: accepted
amended-by: [2026-12-24-pause-while-locked.md, 2026-12-27-news-bookmark-backup.md]
---

# ADR: GitHub changelog feed

## Context

The app shows GitHub's changelog posts, the short notes GitHub publishes about product changes. GitHub has no API for them. The only machine-readable source is an RSS feed on its blog.

The feed is an outside dependency the app does not control. The facts below were observed on 2026-12-15:

- `https://blog.github.com/changelog/feed/` is RSS 2.0 and holds only product changes. The main blog feed mixes them with articles and marketing.
- A page holds the 10 newest posts. `?paged=n` reads older pages, and a page past the end answers 404.
- A page is about 42 KB. The server sends no `ETag` or `Last-Modified`, and `cache-control: max-age=60`, so every check downloads the whole page.
- `github.blog` redirects to `blog.github.com`. A post's `guid` uses the `github.blog` host and its `link` uses `blog.github.com`.
- Categories carry the post type (`changelog-type`: Release, Improvement, Retired) and the products (`changelog-label`).
- About one post in five embeds a `<video>` served from `https://blog.github.com/media/changelog/`. None of 50 posts checked had an iframe.

Showing the posts raises four questions: how the app depends on the feed, what the app-wide content security policy (CSP) must allow so images and videos load, where the posts are stored, and how long they stay.

## Decision

1. **The feed is public, so its client carries no credentials.** It is a separate `reqwest` client, built once, with no token and no `Authorization` header. It imports nothing from `auth` or `github`. It accepts https only (outside mock mode), times out after 20 seconds, caps a response at 2 MB, and follows redirects only to `blog.github.com` and `github.blog`. The GitHub rate-limit gate does not apply, because this is not the GitHub API.
2. **The app reads the feed with the `rss` crate.** It handles the XML, CDATA, and `content:encoded`, so the app has no parser of its own to maintain. The app then checks each item itself: the guid, the title, a post URL on the two blog hosts, and the date. An item that fails a check is skipped and the rest of the feed is kept. A body goes through its own sanitizing policy before it is stored.
3. **A check pages back only to fill a gap.** After page 1, the app fetches the next page only while every post on the last page fetched is new and the oldest of them is within 30 days, up to 10 pages. A first check on an empty table stores page 1 only, because older posts would show as a pile of unread items.
4. **A post stays until the user marks it Done.** The app never deletes a post the user hasn't cleared, because a post that vanished on a timer would be lost to a user who checks less than monthly, with nothing on screen to say so. A done post's row is deleted once it is older than 30 days. Before that, the feed can list it again, and the row keeps it from coming back as new.
5. **Posts live in the account's database, with no backup entry.** The feed is the same for everyone. A shared store would need its own file, its own migrations, and its own cleanup on sign-out and erase, and the read flags still belong to one account. The account's database already has all of that. Losing the table loses the kept posts and their flags, and GitHub's own changelog page still has every post.
6. **The CSP gains the blog's media origin.** `img-src` adds `https://blog.github.com`, and a new `media-src` allows `https://blog.github.com` and nothing else. The post sanitizer keeps an `img` only from the CSP's https `img-src` origins and a `video` `src` or `poster` only from the blog origin. A video has `controls` and `preload="metadata"` set, and autoplay is removed. A test ties the CSP's `img-src` and `media-src` to the sanitizer's constants and pins `script-src`, `connect-src`, and `frame-src`, so the lists cannot drift apart and the CSP cannot widen unnoticed.
7. **The check loop is separate from the inbox sync.** It checks when a session starts, then every 4 hours by the wall clock, and 30 minutes after a failure. A failure logs one line and shows no banner, because a missing changelog costs the user little.

## Alternatives considered

- **The full blog feed.** One feed covers everything GitHub publishes. It mixes articles and marketing in with product changes, and the app would need to filter by category. Rejected.
- **No backfill, page 1 only.** One request per check. After a long sleep or a week offline, the posts published in between are lost for good, since a page holds only 10. Rejected.
- **Deleting every post after 30 days, with no Done.** No control to learn and a bounded table. Posts the user never saw would disappear without warning. Rejected.
- **Done plus a longer expiry, such as 90 days.** It bounds the table, but unread posts still disappear without warning, only later. Rejected.
- **Storing posts outside the account database.** One shared copy. It needs its own storage lifecycle for little saved space. Rejected.
- **Loading media through the Rust core.** No CSP change, because Rust would fetch each file and hand it to the page. It adds a media proxy and its cache. Rejected.
- **Dropping images and videos from posts.** No CSP change. Many posts explain a change with a screenshot or a short video, so the screen would lose most of the point. Rejected.

## Consequences

- The CSP is app-wide, so conversation comments can also show images from `blog.github.com`. Only GitHub can publish files on that host, so this adds no way for another user to load content into the window.
- A change to the feed's format or paging can stop new posts until the app is updated. Saved posts stay.
- A video may not play on Linux without the system's codecs, or on Windows when the file is `.mov`.
- A post edited after 30 days is not fetched again.
- The table grows with the posts the user doesn't clear. GitHub publishes about 60 posts a month, a few megabytes a year with bodies.
- Embeds other than video, such as iframes, are dropped and do not show.
- A check downloads the full page every time, because the server offers no conditional requests.

## Revisit when

- GitHub changes the feed's address, format, or paging, or retires the feed.
- GitHub offers an API for the changelog, or conditional requests on the feed.
- Posts start to embed content that needs another origin, such as iframes.
