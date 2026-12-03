-- The normalizer output format a cached conversation was written in. A row whose format differs from
-- `CONVERSATION_FORMAT` in `conversation/normalize.rs` is fetched again. Rows written before this
-- column existed are format 0.
ALTER TABLE conversation ADD COLUMN format INTEGER NOT NULL DEFAULT 0;
