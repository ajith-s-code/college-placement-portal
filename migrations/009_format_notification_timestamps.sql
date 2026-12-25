-- Rewrite raw ISO / PostgreSQL timestamps already saved inside notifications.message
-- into India time (Asia/Kolkata), e.g. "5 Feb 2027, 5:00 pm".
-- Does not alter email_status or re-queue already-sent notifications.

DO $$
DECLARE
  rec RECORD;
  tok RECORD;
  next_msg TEXT;
  local_ts TIMESTAMP;
  formatted TEXT;
  months TEXT[] := ARRAY['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  hr24 INT;
  hr12 INT;
  period TEXT;
  ts_pattern TEXT := '[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-][0-9]{2}(?::?[0-9]{2})?)';
BEGIN
  FOR rec IN
    SELECT id, message
    FROM notifications
    WHERE message ~ ts_pattern
  LOOP
    next_msg := rec.message;
    FOR tok IN
      SELECT DISTINCT (regexp_matches(rec.message, ts_pattern, 'g'))[1] AS raw_ts
    LOOP
      BEGIN
        local_ts := (tok.raw_ts::timestamptz) AT TIME ZONE 'Asia/Kolkata';
        hr24 := EXTRACT(HOUR FROM local_ts)::int;
        hr12 := CASE WHEN hr24 % 12 = 0 THEN 12 ELSE hr24 % 12 END;
        period := CASE WHEN hr24 >= 12 THEN 'pm' ELSE 'am' END;
        formatted := EXTRACT(DAY FROM local_ts)::int::text
          || ' ' || months[EXTRACT(MONTH FROM local_ts)::int]
          || ' ' || EXTRACT(YEAR FROM local_ts)::int::text
          || ', ' || hr12::text
          || ':' || lpad(EXTRACT(MINUTE FROM local_ts)::int::text, 2, '0')
          || ' ' || period;
        next_msg := replace(next_msg, tok.raw_ts, formatted);
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        -- Leave unrecognized substring untouched.
        NULL;
      END;
    END LOOP;

    IF next_msg <> rec.message THEN
      UPDATE notifications SET message = next_msg WHERE id = rec.id;
    END IF;
  END LOOP;
END $$;
