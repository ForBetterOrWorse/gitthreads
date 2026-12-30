-- Deployment review requests whose environment was not found are looked up again, because the lookup
-- can tell apart runs that began to wait close together. Derived from GitHub.
UPDATE thread SET deployment_checked_for = NULL
WHERE deployment_checked_for IS NOT NULL AND deployment_environment IS NULL;
