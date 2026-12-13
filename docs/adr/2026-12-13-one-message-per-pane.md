---
date: 2026-12-13
status: accepted
amends: [2026-12-05-thread-error-states.md]
---

# ADR: One message per pane

## Context

`2026-12-05-thread-error-states.md` put a failed refresh over a saved conversation in a warning banner flush across the top of the conversation pane, above the thread title. An error PR checks found about the whole pull request used the same spot. That ADR stacked three pane banners in order: a link that failed to open, the refresh error, then "This thread has new updates". The list had its own banner at its top for a triage press that couldn't be saved locally (a full disk) and for Done or Read refused because a thread had new updates.

A review of every error surface found two problems:

- A banner across a pane reads as being about the pane, not the content below the header. A message about the saved conversation belongs with that conversation.
- Two messages stacked in one pane, such as a strip and a box, read as two banners, whatever their levels mean in code.

## Decision

1. **The refresh error and the pull-request error are a bordered warning box at the top of the conversation body**, below the header, where the Delete branch box sits. The copy, variant, and actions are unchanged, and one box shows at a time, the refresh's first.
2. **The conversation pane shows one message at a time.** "This thread has new updates" is the pane's only flush banner. While it shows, the error box is hidden: new updates already say the copy on screen isn't current, and Load moves the thread's update time, so the conversation is fetched again. If that fetch fails, the box shows. The two meet only when the sync works while the thread's fetch fails, mostly brief GitHub server trouble.
3. **Done or Read refused because of new updates is a warning, placed by which thread was pressed.** For the open thread alone, the new-updates banner turns into the warning and keeps Load, so the pane still shows one message. It lasts until the user loads the updates or opens another thread. A later sync that adds to the held updates, or the user's other actions, leave it in place. For any other thread, a dismissible warning app banner shows it with Load updates. Done and Read stay pressable, so a button and its shortcut behave the same.
4. **A triage press that can't be saved locally shows a red, dismissible app banner** that says to free up disk space. A full disk is the realistic cause.
5. **The list has no banner of its own.** A triage press can come from a row button that disappears on hover-out, the bulk bar, the pane header, the attention prompt, or a key, so no control can hold its result.

## Alternatives considered

- **Keep the refresh error as a pane banner.** It stays visible while scrolling. It reads as being about the whole pane, and with new updates it stacks a second strip. Rejected.
- **A short line under the thread title for the refresh error.** It stays visible and doesn't look like a banner. It has no room for Try again or Open on GitHub. Rejected.
- **The error box wins over new updates.** The box would say "couldn't refresh" while Load, the action that fetches again, waited out of sight. Rejected.
- **A "Load new updates" button in the conversation header.** No banner at all. A header button is easy to miss, and new updates change what the user is reading. Rejected.
- **Done and Read unavailable before a press while a thread has new updates**, with the reason in a tooltip, like offline. A list row shows nothing about held updates, so the grayed button would have no visible reason, and a shortcut press would do nothing visible. Rejected.
- **An app banner for every refusal.** It's one rule. On the open thread it repeats the new-updates banner right below it. Rejected.
- **A message next to the control for a save failure.** It works for the bulk bar and the header, but not for row buttons or keys, so it needs a second surface anyway. Rejected for one app banner.

## Consequences

- A refresh error scrolls away with the conversation. The user sees it when the thread opens.
- With a full disk, the failing sync banner can join the save failure banner a few minutes later, so two app banners show.
- This amends decisions 2 and 10 of `2026-12-05-thread-error-states.md`.
