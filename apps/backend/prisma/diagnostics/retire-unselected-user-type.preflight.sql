-- Run against the current schema on a replica or as a read-only operator.
-- The trim character set is ECMAScript String#trim whitespace and line terminators.
BEGIN READ ONLY;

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
  SELECT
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
), category_counts AS (
  SELECT
    count(*) FILTER (WHERE category = 'A') AS a,
    count(*) FILTER (WHERE category = 'B') AS b,
    count(*) FILTER (WHERE category = 'D') AS d,
    count(*) FILTER (WHERE category = 'E') AS e,
    count(*) FILTER (WHERE category = 'ACTIVE_NULL_TYPE') AS active_null_type
  FROM classified
), guard_counts AS (
  SELECT
    count(*) AS move_set_rows,
    count(*) FILTER (WHERE has_admin) AS f,
    count(*) FILTER (WHERE has_approval) AS approval_rows,
    count(*) FILTER (WHERE has_domain_activity) AS domain_activity_rows,
    count(*) FILTER (WHERE has_admin OR has_approval OR has_domain_activity) AS companion_rows
  FROM move_set
)
SELECT jsonb_build_object(
  'A', c.a,
  'B', c.b,
  'D', c.d,
  'E', c.e,
  'F', g.f,
  'activeNullTypeRows', c.active_null_type,
  'moveSetRows', g.move_set_rows,
  'moveSetWithAdmin', g.f,
  'moveSetWithApproval', g.approval_rows,
  'moveSetWithDomainActivity', g.domain_activity_rows,
  'moveSetWithAnyCompanion', g.companion_rows
)
FROM category_counts c CROSS JOIN guard_counts g;

COMMIT;
