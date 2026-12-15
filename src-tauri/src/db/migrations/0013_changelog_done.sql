-- Done on a changelog post. A post stays until the user marks it done. A done post's row stays while
-- the feed can still list it, so a check knows the post and doesn't bring it back.
ALTER TABLE changelog_post ADD COLUMN done INTEGER NOT NULL DEFAULT 0;
