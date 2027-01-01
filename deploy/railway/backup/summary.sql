SELECT json_build_object(
  'databaseMb', round(pg_database_size(current_database()) / 1048576.0),
  'mailWaiting', count(*) FILTER (WHERE state IN ('PENDING', 'SENDING')),
  'mailOldestMinutes', coalesce(floor(extract(epoch FROM now() AT TIME ZONE 'UTC'
    - min("createdAt") FILTER (WHERE state IN ('PENDING', 'SENDING'))) / 60), 0),
  'mailSent', count(*) FILTER (WHERE state = 'SENT' AND "finishedAt" > now() AT TIME ZONE 'UTC' - interval '1 day'),
  'mailFailed', count(*) FILTER (WHERE state IN ('FAILED', 'UNKNOWN')
    AND coalesce("finishedAt", "updatedAt") > now() AT TIME ZONE 'UTC' - interval '1 day')
) FROM public."MailRecipient";
