-- #234: the next migration allows one GitHub account and one password (provider_id = credential) per user. Stop here,
-- with an explanation, if existing rows already break that.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "account" WHERE "provider_id" IN ('github', 'credential')
    GROUP BY "user_id", "provider_id" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'A user has several GitHub accounts or several passwords (account rows with the same user_id and provider_id). Keep one row each (for GitHub, the one whose account_id is the user''s github_id; for credential, the newest updated_at) and delete the others, then run the migrations again. List them with: SELECT user_id, provider_id, array_agg(id) FROM account WHERE provider_id IN (''github'', ''credential'') GROUP BY user_id, provider_id HAVING count(*) > 1;';
  END IF;
END $$;
