-- =============================================================================
-- RETAIL360 — Platform Super Admin Developer Access & Singleton Initialization (006)
-- Non-destructive additive migration:
--   1. Singleton initialization lock table (public.platform_initialization)
--   2. Dedicated Super Admin accounts table (public.platform_admins)
--   3. Revocable server-side sessions table (public.platform_sessions)
--   4. Platform login attempts monitoring table (public.platform_login_attempts)
--   5. Platform audit trail (public.platform_audit_logs)
--   6. Atomic claim_initial_super_admin() PostgreSQL RPC (service_role ONLY)
--   7. Complete RLS lockdown: zero access for anon / authenticated tenant users
-- =============================================================================

-- 1. Singleton initialization state (exactly ONE row allowed: id = 1)
CREATE TABLE IF NOT EXISTS public.platform_initialization (
  id integer PRIMARY KEY CHECK (id = 1),
  initialized boolean NOT NULL DEFAULT false,
  initialized_at timestamptz,
  initialized_by_admin_id text,
  consumed_token_hash text,
  setup_token_invalidated boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_initialization (id, initialized, setup_token_invalidated)
VALUES (1, false, false)
ON CONFLICT (id) DO NOTHING;

-- 2. Dedicated Super Admin accounts (completely isolated from tenant_members)
CREATE TABLE IF NOT EXISTS public.platform_admins (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 5 AND 200),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 120),
  role text NOT NULL DEFAULT 'super_admin' CHECK (role = 'super_admin'),
  is_initial boolean NOT NULL DEFAULT false,
  password_salt text NOT NULL,
  password_hash text NOT NULL,
  password_algo text NOT NULL DEFAULT 'scrypt-n16384-r8-p1',
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_enc text,
  mfa_backup_hashes jsonb NOT NULL DEFAULT '[]'::jsonb,
  failed_login_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  last_login_ip text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Guarantee at the database level that at most ONE initial Super Admin can ever exist
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_admins_single_initial
  ON public.platform_admins (is_initial)
  WHERE is_initial = true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_admins_email_lower
  ON public.platform_admins (lower(email));

-- 3. Server-side revocable Super Admin sessions (stores ONLY SHA-256 hash of cookie token)
CREATE TABLE IF NOT EXISTS public.platform_sessions (
  id text PRIMARY KEY,
  admin_id text NOT NULL REFERENCES public.platform_admins(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  ip_address text,
  user_agent text,
  mfa_verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text
);

CREATE INDEX IF NOT EXISTS idx_platform_sessions_admin_active
  ON public.platform_sessions (admin_id, expires_at)
  WHERE revoked_at IS NULL;

-- 4. Login attempt monitoring
CREATE TABLE IF NOT EXISTS public.platform_login_attempts (
  id text PRIMARY KEY,
  email_attempted text,
  ip_address text,
  user_agent text,
  stage text NOT NULL CHECK (stage IN ('setup', 'password', 'mfa', 'session_check', 'logout')),
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure', 'blocked', 'locked', 'challenge')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_login_attempts_created
  ON public.platform_login_attempts (created_at DESC);

-- 5. Append-only Platform Audit Logs
CREATE TABLE IF NOT EXISTS public.platform_audit_logs (
  id text PRIMARY KEY,
  admin_id text REFERENCES public.platform_admins(id) ON DELETE SET NULL,
  actor_email text,
  action text NOT NULL,
  target_type text,
  target_id text,
  ip_address text,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_created
  ON public.platform_audit_logs (created_at DESC);

-- 6. Strict RLS Lockdown: ZERO direct access from anon or authenticated business users
ALTER TABLE public.platform_initialization ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.platform_initialization FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.platform_admins FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.platform_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.platform_login_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.platform_audit_logs FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.platform_initialization TO service_role;
GRANT ALL ON public.platform_admins TO service_role;
GRANT ALL ON public.platform_sessions TO service_role;
GRANT ALL ON public.platform_login_attempts TO service_role;
GRANT ALL ON public.platform_audit_logs TO service_role;

-- 7. Atomic, race-safe initial Super Admin creation RPC (service_role ONLY)
CREATE OR REPLACE FUNCTION public.claim_initial_super_admin(
  p_admin_id text,
  p_email text,
  p_display_name text,
  p_password_salt text,
  p_password_hash text,
  p_mfa_secret_enc text,
  p_mfa_backup_hashes jsonb,
  p_consumed_token_hash text,
  p_ip_address text DEFAULT NULL,
  p_audit_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_init public.platform_initialization%ROWTYPE;
  v_existing_count integer;
  v_norm_email text;
BEGIN
  v_norm_email := lower(trim(p_email));

  -- Acquire exclusive row lock on the singleton initialization record
  SELECT * INTO v_init
  FROM public.platform_initialization
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.platform_initialization (id, initialized, setup_token_invalidated)
    VALUES (1, false, false)
    ON CONFLICT (id) DO NOTHING;

    SELECT * INTO v_init
    FROM public.platform_initialization
    WHERE id = 1
    FOR UPDATE;
  END IF;

  IF v_init.initialized OR v_init.setup_token_invalidated THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_INITIALIZED',
      'error', 'Platform initialization has already been completed and is permanently disabled.'
    );
  END IF;

  IF v_init.consumed_token_hash IS NOT NULL AND v_init.consumed_token_hash = p_consumed_token_hash THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'TOKEN_CONSUMED',
      'error', 'Initialization credential has already been invalidated.'
    );
  END IF;

  SELECT COUNT(*) INTO v_existing_count FROM public.platform_admins;
  IF v_existing_count > 0 THEN
    UPDATE public.platform_initialization
    SET initialized = true,
        initialized_at = COALESCE(initialized_at, now()),
        setup_token_invalidated = true,
        updated_at = now()
    WHERE id = 1;

    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_INITIALIZED',
      'error', 'A Super Admin account already exists. Public setup is permanently disabled.'
    );
  END IF;

  INSERT INTO public.platform_admins (
    id, email, display_name, role, is_initial,
    password_salt, password_hash, password_algo,
    mfa_enabled, mfa_secret_enc, mfa_backup_hashes, is_active
  ) VALUES (
    p_admin_id, v_norm_email, trim(p_display_name), 'super_admin', true,
    p_password_salt, p_password_hash, 'scrypt-n16384-r8-p1',
    true, p_mfa_secret_enc, p_mfa_backup_hashes, true
  );

  UPDATE public.platform_initialization
  SET initialized = true,
      initialized_at = now(),
      initialized_by_admin_id = p_admin_id,
      consumed_token_hash = p_consumed_token_hash,
      setup_token_invalidated = true,
      updated_at = now()
  WHERE id = 1;

  INSERT INTO public.platform_audit_logs (
    id, admin_id, actor_email, action, target_type, target_id, ip_address, summary, metadata
  ) VALUES (
    COALESCE(NULLIF(trim(p_audit_id), ''), 'paud_' || replace(gen_random_uuid()::text, '-', '')),
    p_admin_id,
    v_norm_email,
    'platform_initialized',
    'platform_admin',
    p_admin_id,
    p_ip_address,
    'Initial Super Admin account claimed and one-time setup credential permanently invalidated.',
    jsonb_build_object('mfa_enabled', true, 'is_initial', true)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'adminId', p_admin_id,
    'email', v_norm_email,
    'initializedAt', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_initial_super_admin(
  text, text, text, text, text, text, jsonb, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_initial_super_admin(
  text, text, text, text, text, text, jsonb, text, text, text
) TO service_role;
