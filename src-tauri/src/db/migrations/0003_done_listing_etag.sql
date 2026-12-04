-- The ETag of page 1 of the done listing (`GET /notifications?all=true&is_done=true`), sent as
-- `If-None-Match` so an unchanged listing costs a free `304`.
ALTER TABLE account ADD COLUMN poll_done_etag TEXT;
