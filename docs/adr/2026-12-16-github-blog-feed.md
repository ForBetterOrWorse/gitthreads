---
date: 2026-12-16
status: accepted
amends:
  - 2026-12-15-github-changelog-feed.md
---

# ADR: GitHub blog feed

## Context

The changelog ADR (`2026-12-15-github-changelog-feed.md`) chose the changelog feed and rejected the full blog feed, because the blog feed mixed articles with product changes and the app would have had to filter it. The app should also show GitHub's blog posts on the same screen, the articles and announcements the changelog does not carry.

The blog feed is an outside dependency. The facts below were observed on 2026-12-16:

- `https://blog.github.com/feed/` is RSS 2.0 with the same paging as the changelog feed: 10 items per page, `?paged=n` for older pages.
- It contains no changelog posts, so the app needs no filter to keep the two apart.
- A post's URL path starts with its section: `https://blog.github.com/<section>/…`. The first `<category>` of the item is the display name of that section, such as AI & ML or Security.
- The other categories are loose tags, and several differ only in case.
- Some posts embed a video as a link with a YouTube thumbnail. The thumbnail's host is not one of the app's allowed image origins.

This raises four questions: how the screen holds two sources, how a blog post is grouped, how each source decides it has a gap to fill, and how a blog video shows.

## Decision

1. **The blog feed is a second source on the same screen.** Each post carries its source (`changelog` or `blog`) and a kind. The kind is the changelog type or the blog section. Both feeds use the token-free client, the parser's item checks, and the sanitizing policy from the changelog ADR. Both are stored in one table.
2. **A blog post's section is its first RSS category.** The category is the display name of the section in the post's URL path. The other categories are ignored. A blog item with no category is skipped, like any item that fails a check. Blog posts have no labels.
3. **The left pane groups by source.** A Changelog group and a Blog group, each with an All item and one item per kind. No item lists both sources together. Items come from the stored posts, so a new type or section appears without an app release.
4. **Each source pages on its own rows.** The paging rule from the changelog ADR runs once per source, and every part of it looks only at that source's stored posts: whether the source has any, whether a page's posts are new, and which done posts are deleted. Both sources are checked on the same schedule, and each is stored on its own, so one failing feed does not block the other. The last-check record is good only when both succeeded.
5. **A blog video keeps its link and loses its thumbnail.** The sanitizer drops the thumbnail image and keeps the link with its `aria-label` and its play marker. The link shows as a play box and opens the video in the browser, like every post link. The app embeds no frame, so `frame-src` stays `'none'`.

## Alternatives considered

- **One paging pass over both feeds.** One rule and one table check. The blog's first check would find the changelog's rows, treat the blog as a gap, and load a month of blog posts as unread. A failing feed would also fail the pass for the other. Rejected.
- **The blog's other categories as groups.** More detail per post. They are loose tags, with case variants that would show as separate groups. Rejected.
- **Separate screens for each source.** Each screen stays simple. It doubles the menu items, the key sequences, and the read flags, and splits one habit, checking what GitHub announced, in two. Rejected.
- **Allowing the video thumbnail's host.** The thumbnail shows. It adds a Google host to the content security policy and tells Google which post the user read. Rejected.
- **Embedding the video in a frame.** The video plays in the app. It needs `frame-src` to open to a third party, which the policy forbids. Rejected.
- **Filtering changelog posts out of the blog feed.** Not needed. The feed has none.

## Consequences

- A change to the blog feed's format or paging stops new blog posts until the app is updated. Changelog posts and saved posts are unaffected.
- A blog video has no thumbnail and does not play in the app.
- A section GitHub renames appears as a new group, and posts already stored keep the old name.
- A check makes at least one request per source, so twice as many as before. Each page is downloaded in full, because neither server offers conditional requests.
- The blog's volume adds to the table. Posts the user does not clear stay, as with the changelog.
- No setting hides one source.

## Revisit when

- GitHub puts changelog posts in the blog feed, or changes the feed's address, format, or paging.
- The URL path stops carrying the section, or the first category stops matching it.
- The user asks to hide one source.
