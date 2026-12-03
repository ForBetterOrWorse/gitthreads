---
date: 2026-12-04
status: accepted
---

# ADR: Expand an attention item in place

## Context

An item of an event category, such as Mentioned you, shows only its events, and the rest of the conversation collapses into "N hidden items" runs with a Load more button each. The prompt above them had a "View full thread" button that switched the sidebar to the thread's home list and opened the thread there. That took the reader out of Need attention to see context they could already reveal run by run with Load more. And once they had clicked every Load more, the prompt still said other activity was collapsed and still offered the full thread, though nothing was left to show.

Reading the item marked only its events read, so a reader who expanded the whole thread inside the item still had the thread unread in its home list, and had to open it there again to clear it.

## Options compared

- **Expand in place with one toggle.** The prompt's button shows every hidden run in place, and once all of them show, it collapses them again. The button follows Load more, so clicking each run by hand reaches the same state.
- **Hide the prompt once everything shows.** Simpler, but the reader loses the way back to only the events, and the panel no longer says which view it is in.
- **Keep View full thread as navigation.** The home list already shows the whole thread, but switching lists loses the reader's place in Need attention for something the panel can show itself. Rejected.
- **Remember the expansion per item.** The panel would reopen expanded. A Mentioned you item exists to show the mentions, so a reader who comes back to it should see them first. Rejected: each open starts collapsed.

On read state and Done:

- **Mark the thread read when the whole thread shows.** Seeing every item of the thread is what opening it in its home list does, so it has the same effect: the thread is marked read on GitHub, which also marks its other items read.
- **Mark the thread done whenever the item is marked done.** Done on an event item clears it on the user's computer only. Done on the thread marks it Done on GitHub, which clears its other Need attention items, such as a review request on the same pull request that the user still owes, hides activity the user has not seen when the panel is still collapsed, and removes the thread from Your PRs or Your issues, where users clean up merged branches. Rejected.
- **Mark the thread done with the item only when that is safe.** The whole thread shows, the thread has no other item, and its home is a repository. It avoids the harm above, but the same button would then do different things under conditions the user cannot see. Rejected.
- **A separate Mark thread as done button in the prompt.** Shown once the whole thread shows. Each button always does the same thing, and the user can finish the thread without leaving Need attention.

## Decision

The item prompt has one button that expands every hidden run in place ("Show all") or, once every run shows, collapses them all ("Show less"). The prompt's title says which view shows, so the labels stay short. The expanded runs are state of the conversation pane for the open item (`useAttentionExpansion` in `src/components/conversation/use-attention-expansion.ts`), shared by the prompt and the timeline, and reset whenever another item opens.

When every hidden run shows, or the item's events are the whole conversation, the pane marks the thread read. Collapsing again marks nothing unread. A thread with new updates is not marked read, as anywhere else.

Once the whole thread shows, the prompt also has **Mark thread as done**, which marks the thread Done exactly as Mark as done does in its home list. The header's Mark as done still clears only the item. The button names the thread so that it never shares a name with the header's button, which does something else.

## Consequences

- The sidebar never changes from inside an item panel. A reader who wants the thread in its home list selects that list.
- Expanding the whole thread of a Mentioned you item also marks the thread's other items read, such as its review request item, because the reader has seen those events.
- An item whose events are the whole conversation marks its thread read on open, once the conversation loads.
