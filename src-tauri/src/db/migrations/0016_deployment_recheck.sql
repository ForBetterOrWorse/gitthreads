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
