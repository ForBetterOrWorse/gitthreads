-- The inbox list reads bookmarked threads of any done state in `updated_at` order.
CREATE INDEX thread_bookmarked_updated ON thread (updated_at DESC) WHERE bookmarked = 1;
-- Cleared events stay until their thread is deleted, so the reads of uncleared events use an index
-- that holds only those, in the order `for_ui` returns them.
CREATE INDEX attention_event_uncleared ON attention_event (thread_id, created_at, event_id) WHERE cleared = 0;
