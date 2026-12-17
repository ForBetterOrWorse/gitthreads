-- The handles (`org/slug`) of the user's teams that a team mention or team review request names, as a
-- JSON array. Derived from GitHub, so the next check that reads the event rebuilds it. NULL for an
-- event of another category, and when the event's teams are unknown.
ALTER TABLE attention_event ADD COLUMN teams TEXT;
