\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\if :{?snapshot}
SET TRANSACTION SNAPSHOT :'snapshot';
\endif
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, MDY';
SET LOCAL extra_float_digits = 3;
SET LOCAL search_path = pg_catalog;
SELECT format($q$
  SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(j, chr(10) ORDER BY j COLLATE "C"), ''), 'UTF8')), 'hex')
  FROM (SELECT row_to_json(t)::text AS j FROM %I.%I AS t) AS rows;
$q$, n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'm') AND n.nspname NOT IN ('information_schema', 'pg_catalog') AND n.nspname NOT LIKE 'pg_%'
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C" \gexec
SELECT format('SELECT %L,last_value,is_called FROM %I.%I;', schemaname || '.' || sequencename, schemaname, sequencename)
FROM pg_sequences ORDER BY schemaname COLLATE "C", sequencename COLLATE "C" \gexec
SELECT 'index', count(*), encode(sha256(convert_to(string_agg(pg_get_indexdef(i.indexrelid) || i.indisvalid::text, chr(10) ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"), 'UTF8')), 'hex')
FROM pg_index i JOIN pg_class c ON i.indexrelid = c.oid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'user_consolidation_backup');
SELECT 'constraint', count(*), encode(sha256(convert_to(string_agg(c.conname || pg_get_constraintdef(c.oid) || c.convalidated::text, chr(10) ORDER BY n.nspname COLLATE "C", t.relname COLLATE "C", c.conname COLLATE "C"), 'UTF8')), 'hex')
FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname IN ('public', 'user_consolidation_backup');
COMMIT;
