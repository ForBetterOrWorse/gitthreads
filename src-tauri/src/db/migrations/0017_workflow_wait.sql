-- 1 marks a row the app made for a pull request whose workflows wait for approval, which GitHub has
-- never heard of.
ALTER TABLE thread ADD COLUMN workflow_wait INTEGER NOT NULL DEFAULT 0;
