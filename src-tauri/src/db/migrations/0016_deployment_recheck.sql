-- Deployment review requests whose environment was not found are looked up again, because the lookup
-- can tell apart runs that began to wait close together. Derived from GitHub.
UPDATE thread SET deployment_checked_for = NULL
WHERE deployment_checked_for IS NOT NULL AND deployment_environment IS NULL;

-- GitHub records a merge as a merged event and a closed event, and an activity check stores only the
-- merge. A merged pull request can't be reopened, so a stored close with no reopen after it belongs
-- to the merge.
DELETE FROM update_event
WHERE kind = 'closed'
  AND EXISTS (
      SELECT 1 FROM update_event merge
      WHERE merge.thread_id = update_event.thread_id AND merge.kind = 'merged'
  )
  AND NOT EXISTS (
      SELECT 1 FROM update_event reopen
      WHERE reopen.thread_id = update_event.thread_id AND reopen.kind = 'reopened'
        AND julianday(reopen.created_at) > julianday(update_event.created_at)
  );

-- A rule's `open` status covers only threads a person replied to, and `new` covers the others, so a
-- rule with `open` gets both. Statuses are saved in a fixed order with `new` first, so a list that
-- starts with `open` has no `new`.
-- A rule that already has both, and is otherwise equal, takes over the On state and the start time.
UPDATE auto_done_filter
SET active_since = CASE WHEN auto_done_filter.enabled
        THEN min(auto_done_filter.active_since, narrow.active_since)
        ELSE narrow.active_since END,
    enabled = 1
FROM auto_done_filter narrow
WHERE narrow.enabled AND narrow.id <> auto_done_filter.id
  AND auto_done_filter.conditions = replace(narrow.conditions,
      '"field":"status","op":"any","values":["open"',
      '"field":"status","op":"any","values":["new","open"');
DELETE FROM auto_done_filter
WHERE EXISTS (
    SELECT 1 FROM auto_done_filter wide
    WHERE wide.id <> auto_done_filter.id
      AND wide.conditions = replace(auto_done_filter.conditions,
          '"field":"status","op":"any","values":["open"',
          '"field":"status","op":"any","values":["new","open"')
);
UPDATE auto_done_filter
SET conditions = replace(conditions,
    '"field":"status","op":"any","values":["open"',
    '"field":"status","op":"any","values":["new","open"');
