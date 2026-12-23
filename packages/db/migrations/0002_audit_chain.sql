-- Hash-chained audit append and verification (SPEC 7).
-- The app role cannot insert into audit_events directly; it calls audit_append(),
-- which serialises writers, links each event to the previous hash, and returns it.
REVOKE INSERT ON audit_events FROM app_rw;--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_canonical(
  p_id uuid, p_occurred_at timestamptz, p_actor_user_id uuid, p_actor_org_id uuid,
  p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb,
  p_ip text, p_user_agent text, p_request_id text
) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'id', p_id,
    'occurred_at', to_char(p_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'actor_user_id', p_actor_user_id,
    'actor_org_id', p_actor_org_id,
    'action', p_action,
    'entity_type', p_entity_type,
    'entity_id', p_entity_id,
    'before', p_before,
    'after', p_after,
    'ip', p_ip,
    'user_agent', p_user_agent,
    'request_id', p_request_id
  )::text
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_append(
  p_id uuid, p_actor_user_id uuid, p_actor_org_id uuid, p_action text, p_entity_type text,
  p_entity_id text, p_before jsonb, p_after jsonb, p_ip text, p_user_agent text, p_request_id text
) RETURNS TABLE(seq bigint, hash text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_prev text;
  v_now timestamptz := clock_timestamp();
  v_hash text;
  v_seq bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(7461001);
  SELECT a.hash INTO v_prev FROM audit_events a ORDER BY a.seq DESC LIMIT 1;
  v_prev := coalesce(v_prev, repeat('0', 64));
  v_hash := encode(sha256(convert_to(v_prev || audit_canonical(p_id, v_now, p_actor_user_id, p_actor_org_id,
            p_action, p_entity_type, p_entity_id, p_before, p_after, p_ip, p_user_agent, p_request_id), 'UTF8')), 'hex');
  INSERT INTO audit_events(id, occurred_at, actor_user_id, actor_org_id, action, entity_type, entity_id,
                           before, after, ip, user_agent, request_id, prev_hash, hash)
  VALUES (p_id, v_now, p_actor_user_id, p_actor_org_id, p_action, p_entity_type, p_entity_id,
          p_before, p_after, p_ip, p_user_agent, p_request_id, v_prev, v_hash)
  RETURNING audit_events.seq INTO v_seq;
  RETURN QUERY SELECT v_seq, v_hash;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_append(uuid, uuid, uuid, text, text, text, jsonb, jsonb, text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_append(uuid, uuid, uuid, text, text, text, jsonb, jsonb, text, text, text) TO app_rw;--> statement-breakpoint

-- Returns one row per broken link (empty result = chain intact).
CREATE OR REPLACE FUNCTION audit_verify_chain()
RETURNS TABLE(seq bigint, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH ordered AS (
    SELECT a.*, lag(a.hash) OVER (ORDER BY a.seq) AS expected_prev
    FROM audit_events a
  )
  SELECT o.seq,
         CASE
           WHEN o.prev_hash <> coalesce(o.expected_prev, repeat('0', 64)) THEN 'prev_hash does not match previous event'
           ELSE 'hash does not match event contents'
         END
  FROM ordered o
  WHERE o.prev_hash <> coalesce(o.expected_prev, repeat('0', 64))
     OR o.hash <> encode(sha256(convert_to(o.prev_hash || audit_canonical(o.id, o.occurred_at, o.actor_user_id,
          o.actor_org_id, o.action, o.entity_type, o.entity_id, o.before, o.after, o.ip, o.user_agent, o.request_id), 'UTF8')), 'hex')
  ORDER BY o.seq
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_verify_chain() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_verify_chain() TO app_rw;
