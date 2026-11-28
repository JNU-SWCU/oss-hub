BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10min';
LOCK TABLE public."User" IN ACCESS EXCLUSIVE MODE;

DO $precheck$
DECLARE
  counts record;
BEGIN
  WITH classified AS (
  SELECT u."id", u."approvalRequestId", u."approvalStatus",
    CASE
      WHEN u."accountStatus" = 'ACTIVE' AND u."type" = 'UNSELECTED' THEN 'A'
      WHEN u."accountStatus" = 'ACTIVE' AND u."type" IN ('STUDENT', 'STAFF') AND (
        u."profileCreatedAt" IS NOT NULL
        AND char_length(normalize(btrim(u."name", trim_chars.chars), NFC)) BETWEEN 1 AND 100
        AND char_length(normalize(btrim(u."department", trim_chars.chars), NFC)) BETWEEN 1 AND 100
        AND CASE WHEN u."studentId" IS NULL THEN u."type" = 'STAFF'
                 ELSE u."studentId" COLLATE "C" ~ '^[0-9]{6,10}$'
            END
      ) IS NOT TRUE THEN 'B'
      WHEN u."accountStatus" = 'DEACTIVATED' AND u."type" IN ('STUDENT', 'STAFF') THEN 'D'
      WHEN u."accountStatus" = 'DEACTIVATED' AND u."type" = 'UNSELECTED' THEN 'E'
      WHEN u."accountStatus" = 'ACTIVE' AND u."type" IS NULL THEN 'ACTIVE_NULL_TYPE'
    END AS category
  FROM public."User" u
  CROSS JOIN (VALUES (U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) AS trim_chars(chars)
), move_set AS (
  SELECT u."id", u.category,
    EXISTS (SELECT 1 FROM public."Admin" a WHERE a."userId" = u."id") AS has_admin,
    (
      u."approvalRequestId" IS NOT NULL OR u."approvalStatus" = 'PENDING'
      OR EXISTS (
        SELECT 1 FROM public."UserHistory" h
        WHERE (h."userId" = u."id" OR h."actorId" = u."id")
          AND (
            h."event" IN ('APPROVAL_REQUESTED', 'APPROVED', 'REJECTED', 'REVOKED', 'REQUEST_SUPERSEDED')
            OR (h."event" = 'LEGACY_IMPORT' AND (
              h."data"->>'recordKind' = 'REQUEST_SNAPSHOT'
              OR (h."data"->>'recordKind' = 'AUDIT_EVENT' AND (
                h."data"#>>'{original,targetType}' = 'ROLE_REQUEST'
                OR h."data"#>>'{original,action}' IN (
                  'STAFF_ROLE_REQUEST_APPROVED', 'STAFF_ROLE_REQUEST_RESTORED',
                  'STAFF_ROLE_REQUEST_REJECTED', 'STAFF_ROLE_REQUEST_REVOKED',
                  'GRANT_STAFF_ACCESS', 'REVOKE_STAFF_ACCESS'
                )
              ))
            ))
          )
      )
    ) AS has_approval,
    (
      EXISTS (
        SELECT 1 FROM public."TeamHistory" h
        WHERE h."actorId" = u."id"
          OR h."data"#>'{invitation,inviteeId}' = to_jsonb(u."id")
          OR h."data"#>'{invitation,invitedById}' = to_jsonb(u."id")
      )
      OR EXISTS (
        SELECT 1 FROM public."Team" t
        WHERE t."applicantId" = u."id" OR t."processedById" = u."id" OR t."leaderId" = u."id"
      )
      OR EXISTS (SELECT 1 FROM public."TeamMember" m WHERE m."userId" = u."id")
      OR EXISTS (
        SELECT 1 FROM public."TeamInvitation" i WHERE i."inviteeId" = u."id" OR i."invitedById" = u."id"
      )
      OR EXISTS (SELECT 1 FROM public."File" f WHERE f."uploaderId" = u."id")
      OR EXISTS (SELECT 1 FROM public."Submission" s WHERE s."submittedById" = u."id")
      OR EXISTS (SELECT 1 FROM public."SubmissionHistory" h WHERE h."actorId" = u."id")
      OR EXISTS (SELECT 1 FROM public."Program" p WHERE p."createdById" = u."id")
      OR EXISTS (SELECT 1 FROM public."User" d WHERE d."approvalDecidedById" = u."id")
      OR EXISTS (SELECT 1 FROM public."Admin" a WHERE a."grantedById" = u."id")
    ) AS has_domain_activity
  FROM classified u
  WHERE u.category IN ('A', 'B')
)
  SELECT
    (SELECT count(*) FROM classified WHERE category = 'A') AS a,
    (SELECT count(*) FROM classified WHERE category = 'B') AS b,
    (SELECT count(*) FROM classified WHERE category = 'D') AS d,
    (SELECT count(*) FROM classified WHERE category = 'E') AS e,
    (SELECT count(*) FROM classified WHERE category = 'ACTIVE_NULL_TYPE') AS active_null,
    count(*) FILTER (WHERE has_admin) AS f,
    count(*) FILTER (WHERE has_approval) AS approval,
    count(*) FILTER (WHERE has_domain_activity) AS activity,
    coalesce(jsonb_object_agg(id, category), '{}'::jsonb) AS targets
  INTO counts FROM move_set;
  RAISE NOTICE 'User type retirement: A=%, B=%, D=%, E=%, F=%, active NULL=%, approval=%, activity=%',
    counts.a, counts.b, counts.d, counts.e, counts.f, counts.active_null, counts.approval, counts.activity;
  IF counts.e + counts.f + counts.active_null + counts.approval + counts.activity > 0 THEN
    RAISE EXCEPTION 'User type retirement: preflight guard failed';
  END IF;

  CREATE TEMP TABLE retirement_targets ON COMMIT DROP AS
  SELECT u.id, u.type::text AS previous_type, u."accountStatus"::text AS previous_status, targets.value AS category
  FROM jsonb_each_text(counts.targets) targets JOIN public."User" u ON u.id = targets.key;
  CREATE TEMP TABLE retirement_deactivated ON COMMIT DROP AS
  SELECT id, md5(to_jsonb(u)::text) AS row_hash FROM public."User" u
  WHERE "accountStatus" = 'DEACTIVATED' AND type IN ('STUDENT', 'STAFF');
  CREATE TEMP TABLE retirement_counts ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM public."User") AS users,
         (SELECT count(*) FROM public."UserHistory") AS history,
         (SELECT count(*) FROM public."UserPolicy") AS policies,
         (SELECT count(*) FROM public."LoginHistory") AS logins;
END
$precheck$;

DO $backup$
BEGIN
  IF current_setting('signup.retain_retirement_backup', true) = 'on' THEN
    CREATE SCHEMA user_type_retirement_backup;
    REVOKE ALL ON SCHEMA user_type_retirement_backup FROM PUBLIC;
    CREATE TABLE user_type_retirement_backup.retired_users (
      user_id text PRIMARY KEY, previous_type text NOT NULL, previous_status text NOT NULL,
      row_snapshot jsonb NOT NULL, category text NOT NULL, backed_up_at timestamptz NOT NULL
    );
    REVOKE ALL ON TABLE user_type_retirement_backup.retired_users FROM PUBLIC;
    INSERT INTO user_type_retirement_backup.retired_users
    SELECT t.id, t.previous_type, t.previous_status, to_jsonb(u), t.category, transaction_timestamp()
    FROM retirement_targets t JOIN public."User" u USING (id);
    CREATE FUNCTION user_type_retirement_backup.deny_mutation() RETURNS trigger LANGUAGE plpgsql AS $deny$
    BEGIN
      RAISE EXCEPTION 'User type retirement backup is immutable';
    END
    $deny$;
    CREATE TRIGGER retired_users_deny_mutation BEFORE UPDATE OR DELETE OR TRUNCATE
    ON user_type_retirement_backup.retired_users FOR EACH STATEMENT
    EXECUTE FUNCTION user_type_retirement_backup.deny_mutation();
  END IF;
END
$backup$;

ALTER TABLE public."User"
  ALTER COLUMN type DROP NOT NULL,
  ALTER COLUMN type DROP DEFAULT,
  DROP CONSTRAINT "User_studentDepartment_check",
  DROP CONSTRAINT "User_profile_presence_check",
  DROP CONSTRAINT "User_approval_type_check",
  DROP CONSTRAINT "User_studentId_requires_student_check";

CREATE TEMP TABLE retirement_moved (id text PRIMARY KEY) ON COMMIT DROP;
WITH moved AS (
  UPDATE public."User" u SET
    type = NULL, "accountStatus" = 'DEACTIVATED', "sessionVersion" = u."sessionVersion" + 1,
    name = NULL, department = NULL, "departmentType" = NULL, "studentId" = NULL, "staffNumber" = NULL,
    phone = NULL, "profileCreatedAt" = NULL, "profileUpdatedAt" = NULL,
    "approvalStatus" = 'NOT_REQUIRED', "approvalRequestId" = NULL, "approvalRequestedAt" = NULL,
    "approvalDecidedAt" = NULL, "approvalDecidedById" = NULL, "approvalReason" = NULL
  FROM retirement_targets t WHERE u.id = t.id
  RETURNING u.id, u.type
)
INSERT INTO retirement_moved SELECT id FROM moved WHERE type IS NULL;

DROP MATERIALIZED VIEW public.ranking_streak_snapshot;
DROP MATERIALIZED VIEW public.ranking_streak_prepared;

CREATE TYPE public."UserType_new" AS ENUM ('STUDENT', 'STAFF');
ALTER TABLE public."User" ALTER COLUMN type TYPE public."UserType_new" USING type::text::public."UserType_new";
DROP TYPE public."UserType";
ALTER TYPE public."UserType_new" RENAME TO "UserType";

CREATE MATERIALIZED VIEW ranking_streak_prepared AS
WITH students AS (
  SELECT "githubId" AS github_id, login FROM "User" WHERE type = 'STUDENT' AND login <> ''
), changes AS (
  -- Only the final state of a stream on a Seoul day contributes to the
  -- global end-of-day snapshot. Period 0 folds all years and visibilities.
  SELECT DISTINCT ON (period, github_id, year, visibility, day)
    period, github_id, year, visibility, day, commit_count, pull_request_count,
    issue_count, repository_count, star_count
  FROM github_user_activity_history h JOIN students USING (github_id)
  CROSS JOIN LATERAL (SELECT (h.observed_at AT TIME ZONE 'Asia/Seoul')::date AS day) d
  CROSS JOIN LATERAL (VALUES (0), (h.year)) p(period)
  WHERE period = 0 OR EXTRACT(YEAR FROM day) = period
  ORDER BY period, github_id, year, visibility, day, observed_at DESC
), numbered AS (
  SELECT changes.*, dense_rank() OVER (PARTITION BY period ORDER BY day) AS n FROM changes
), intervals AS (
  SELECT numbered.*, coalesce(
    lead(n) OVER (PARTITION BY period, github_id, year, visibility ORDER BY n) - 1,
    max(n) OVER (PARTITION BY period)
  ) AS last_n FROM numbered
), folded AS (
  -- Expand only actual observed days within each stream's validity interval.
  SELECT period, event, github_id, sum(commit_count) AS commits, sum(pull_request_count) AS prs,
    sum(issue_count) AS issues, sum(repository_count) AS repos,
    (array_agg(star_count ORDER BY year DESC) FILTER (WHERE visibility = 'PUBLIC'))[1] AS stars
  FROM intervals CROSS JOIN LATERAL generate_series(n, last_n) event
  GROUP BY period, event, github_id
), scores AS (
  SELECT period, day, github_id, login, coalesce(commits, 0) AS commits,
    coalesce(prs, 0) AS prs, coalesce(issues, 0) AS issues,
    coalesce(repos, 0) AS repos, coalesce(stars, 0) AS stars
  FROM (SELECT DISTINCT period, n AS event, day FROM numbered) days
  CROSS JOIN students LEFT JOIN folded USING (period, event, github_id)
), ranked AS (
  -- Same tie order as RANKING_ORDER_BY_SQL (including numeric GitHub ID).
  SELECT period, day, github_id, row_number() OVER (PARTITION BY period, day ORDER BY
    commits + prs + issues + repos + stars DESC, commits DESC, prs DESC, issues DESC,
    repos DESC, stars DESC, lower(login) COLLATE "C", github_id) AS rank FROM scores
), runs AS (
  SELECT ranked.*, lag(rank) OVER (PARTITION BY period, github_id ORDER BY day) AS prior FROM ranked
), latest AS (
  SELECT DISTINCT ON (period, github_id) period, github_id, rank,
    max(day) FILTER (WHERE rank IS DISTINCT FROM prior) OVER student AS rank_held_since,
    max(day) FILTER (WHERE rank <= 10 AND (prior IS NULL OR prior > 10)) OVER student AS top_ten_since
  FROM runs WINDOW student AS (PARTITION BY period, github_id)
  ORDER BY period, github_id, day DESC
)
SELECT * FROM latest WHERE rank <= 10;
CREATE UNIQUE INDEX ranking_streak_prepared_key ON ranking_streak_prepared (period, github_id);

CREATE MATERIALIZED VIEW ranking_streak_snapshot AS SELECT * FROM ranking_streak_prepared;
CREATE UNIQUE INDEX ranking_streak_snapshot_key ON ranking_streak_snapshot (period, github_id);

ALTER TABLE public."User"
  ADD CONSTRAINT "User_studentDepartment_check" CHECK (
    type IS DISTINCT FROM 'STUDENT' OR "departmentType" IS NULL OR "departmentType" IS NOT DISTINCT FROM 'DEPARTMENT'),
  ADD CONSTRAINT "User_profile_presence_check" CHECK (
    ("profileCreatedAt" IS NULL AND "profileUpdatedAt" IS NULL AND name IS NULL AND department IS NULL
      AND "departmentType" IS NULL AND "studentId" IS NULL AND "staffNumber" IS NULL)
    OR ("profileCreatedAt" IS NOT NULL AND "profileUpdatedAt" IS NOT NULL AND name IS NOT NULL
      AND department IS NOT NULL AND "departmentType" IS NOT NULL AND type IS NOT NULL)),
  ADD CONSTRAINT "User_approval_type_check" CHECK (
    (type IS NOT DISTINCT FROM 'STAFF' AND "approvalStatus" IS DISTINCT FROM 'NOT_REQUIRED')
    OR (type IS DISTINCT FROM 'STAFF' AND "approvalStatus" IS NOT DISTINCT FROM 'NOT_REQUIRED'
      AND "approvalRequestId" IS NULL AND "approvalRequestedAt" IS NULL AND "approvalDecidedAt" IS NULL
      AND "approvalDecidedById" IS NULL AND "approvalReason" IS NULL)),
  ADD CONSTRAINT "User_studentId_requires_student_check" CHECK (
    "studentId" IS NULL OR type IS NOT DISTINCT FROM 'STUDENT'),
  ADD CONSTRAINT "User_empty_type_check" CHECK (
    type IS NOT NULL OR ("accountStatus" IS NOT DISTINCT FROM 'DEACTIVATED' AND name IS NULL AND department IS NULL
      AND "departmentType" IS NULL AND "studentId" IS NULL AND "staffNumber" IS NULL AND phone IS NULL
      AND "profileCreatedAt" IS NULL AND "profileUpdatedAt" IS NULL AND "approvalStatus" IS NOT DISTINCT FROM 'NOT_REQUIRED'
      AND "approvalRequestId" IS NULL AND "approvalRequestedAt" IS NULL AND "approvalDecidedAt" IS NULL
      AND "approvalDecidedById" IS NULL AND "approvalReason" IS NULL));

CREATE TEMP TABLE retirement_imported (id text PRIMARY KEY) ON COMMIT DROP;
WITH imported AS (
  INSERT INTO public."UserHistory" (id, "userId", event, source, "sourceTable", "sourceId", "sourcePart", data)
  SELECT 'migration:type-retirement:' || t.id, t.id, 'LEGACY_IMPORT', 'MIGRATION', 'User', t.id, 'type-retirement',
    jsonb_build_object('schemaVersion', 1, 'recordKind', 'USER_TYPE_RETIREMENT',
      'before', jsonb_build_object('type', t.previous_type, 'accountStatus', t.previous_status),
      'after', jsonb_build_object('type', NULL, 'accountStatus', 'DEACTIVATED'))
  FROM retirement_targets t JOIN retirement_moved m USING (id)
  RETURNING "sourceId"
)
INSERT INTO retirement_imported SELECT "sourceId" FROM imported;

DO $verify$
BEGIN
  IF EXISTS (
    SELECT id FROM (
      SELECT id FROM retirement_targets UNION ALL SELECT id FROM retirement_moved
      UNION ALL SELECT id FROM retirement_imported
    ) all_ids GROUP BY id HAVING count(*) <> 3
  ) THEN
    RAISE EXCEPTION 'User type retirement: target, update and history sets differ';
  END IF;
  IF EXISTS (
    SELECT 1 FROM retirement_deactivated d LEFT JOIN public."User" u USING (id)
    WHERE d.row_hash IS DISTINCT FROM md5(to_jsonb(u)::text)
  ) OR EXISTS (
    SELECT 1 FROM public."User" u WHERE u.type IS NULL AND (
      u."accountStatus" IS DISTINCT FROM 'DEACTIVATED' OR u.name IS NOT NULL OR u.department IS NOT NULL
      OR u."departmentType" IS NOT NULL OR u."studentId" IS NOT NULL OR u."staffNumber" IS NOT NULL OR u.phone IS NOT NULL
      OR u."profileCreatedAt" IS NOT NULL OR u."profileUpdatedAt" IS NOT NULL
      OR u."approvalStatus" IS DISTINCT FROM 'NOT_REQUIRED' OR u."approvalRequestId" IS NOT NULL
      OR u."approvalRequestedAt" IS NOT NULL OR u."approvalDecidedAt" IS NOT NULL
      OR u."approvalDecidedById" IS NOT NULL OR u."approvalReason" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'User type retirement: invalid deactivated rows';
  END IF;
  IF EXISTS (
    SELECT 1 FROM retirement_counts c WHERE users <> (SELECT count(*) FROM public."User")
      OR history + (SELECT count(*) FROM retirement_imported) <> (SELECT count(*) FROM public."UserHistory")
      OR policies <> (SELECT count(*) FROM public."UserPolicy") OR logins <> (SELECT count(*) FROM public."LoginHistory")
  ) THEN
    RAISE EXCEPTION 'User type retirement: unexpected writes during fenced migration';
  END IF;
  IF current_setting('signup.retain_retirement_backup', true) = 'on' THEN
    IF EXISTS (
      SELECT 1 FROM retirement_targets t FULL JOIN user_type_retirement_backup.retired_users b ON b.user_id = t.id
      WHERE t.id IS NULL OR b.user_id IS NULL
    ) THEN
      RAISE EXCEPTION 'User type retirement: backup does not match targets';
    END IF;
  END IF;
END
$verify$;
COMMIT;
