ALTER TABLE "memberships" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_staff_with_role(p_role text) RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.email, u.name
  FROM memberships m
  JOIN auth_user u ON u.id = m.user_id
  JOIN organizations o ON o.id = m.org_id
  WHERE m.role_key = p_role AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
    AND o.type = 'platform' AND o.status = 'active' AND u.status = 'active'
$$;
