CREATE TABLE IF NOT EXISTS public.hof_order_rate_limits (
  identifier_hash text PRIMARY KEY CHECK (identifier_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0)
);
ALTER TABLE public.hof_order_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hof_order_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.hof_order_rate_limits TO service_role;
CREATE OR REPLACE FUNCTION public.consume_hof_order_rate_limit(p_identifier_hash text,p_limit integer,p_window_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_count integer;
BEGIN
  IF p_identifier_hash IS NULL OR p_identifier_hash !~ '^[a-f0-9]{64}$'
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 20
     OR p_window_seconds IS NULL OR p_window_seconds < 60 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;
  INSERT INTO public.hof_order_rate_limits AS current_limit(identifier_hash,window_started_at,request_count)
  VALUES (p_identifier_hash,now(),1)
  ON CONFLICT(identifier_hash) DO UPDATE
  SET window_started_at=CASE WHEN current_limit.window_started_at <= now()-make_interval(secs=>p_window_seconds) THEN now() ELSE current_limit.window_started_at END,
      request_count=CASE WHEN current_limit.window_started_at <= now()-make_interval(secs=>p_window_seconds) THEN 1 ELSE current_limit.request_count+1 END
  RETURNING request_count INTO v_count;
  IF random() < 0.01 THEN
    DELETE FROM public.hof_order_rate_limits WHERE window_started_at < now()-interval '2 days';
  END IF;
  RETURN v_count <= p_limit;
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_hof_order_rate_limit(text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.consume_hof_order_rate_limit(text,integer,integer) TO service_role;
