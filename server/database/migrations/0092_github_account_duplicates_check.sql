-- Stage 06C: the next migration makes (provider_id, account_id) unique for GitHub accounts, so one GitHub identity can
-- never belong to two Veerify users. Stop here, with an explanation, if existing rows already break that.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "account" WHERE "provider_id" = 'github' GROUP BY "account_id" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Several account rows share one GitHub account (provider_id = github, same account_id). Keep one row per GitHub account_id (the user who should own it) and delete the others, then run the migrations again. List them with: SELECT account_id, array_agg(user_id) FROM account WHERE provider_id = ''github'' GROUP BY account_id HAVING count(*) > 1;';
  END IF;
END $$;
