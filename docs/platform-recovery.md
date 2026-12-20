# Retail360 Platform Control — Developer Recovery Procedure

Once the initial Super Admin account is claimed through `/platform-setup`, public initialization is permanently disabled at both the API and PostgreSQL database levels (`public.platform_initialization.initialized = true` and `setup_token_invalidated = true`).

There is intentionally **no public endpoint** that can reset, recover, or recreate the Super Admin account.

## First-Time Setup Checklist

1. Run `supabase/migrations/006_platform_super_admin.sql` in the Supabase SQL Editor.
2. Generate a unique high-entropy credential (at least 24 characters):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
3. Add it to your server Secrets as `PLATFORM_SETUP_TOKEN` (never expose it in frontend env vars).
4. Optionally configure `PLATFORM_ENCRYPTION_KEY` (32+ random characters) in server Secrets so encrypted MFA secrets survive key rotations of other secrets.
5. Open `/platform-setup`, complete the credential + strong password form, enroll your authenticator app, save the 8 single-use recovery codes offline, and confirm your live 6-digit TOTP code.
6. Remove `PLATFORM_SETUP_TOKEN` from your server Secrets after initialization completes (it is already permanently invalidated in the database as well).

## Emergency Access Recovery (Authenticated Developer Only)

Access recovery requires **direct authenticated ownership of the Supabase PostgreSQL project** (database owner / `service_role` SQL Editor access).

### Option A: Lost Authenticator Device (Have Recovery Code)
1. Go to `/platform-control/login` and sign in with your email and password.
2. Enter one of your 8 single-use recovery codes at the MFA step. That code is consumed permanently.

### Option B: Lost Password or All Recovery Codes
1. Generate a fresh `scrypt` salt and hash locally on a trusted developer machine:
   ```bash
   node -e "const c=require('crypto');const pw=process.argv[1];const s=c.randomBytes(16).toString('hex');console.log(JSON.stringify({salt:s,hash:c.scryptSync(pw,s,32,{N:16384,r:8,p:1}).toString('hex')}))" 'YOUR_NEW_STRONG_PASSWORD_12+!'
   ```
2. In the **Supabase SQL Editor** (authenticated as project owner), update the existing Super Admin row and revoke every active session:
   ```sql
   UPDATE public.platform_admins
   SET password_salt = '<SALT_FROM_STEP_1>',
       password_hash = '<HASH_FROM_STEP_1>',
       failed_login_attempts = 0,
       locked_until = NULL,
       updated_at = now()
   WHERE is_initial = true;

   UPDATE public.platform_sessions
   SET revoked_at = now(),
       revoked_reason = 'developer_recovery_reset'
   WHERE revoked_at IS NULL;

   INSERT INTO public.platform_audit_logs (id, actor_email, action, summary)
   VALUES (
     'paud_' || replace(gen_random_uuid()::text, '-', ''),
     'db-owner-recovery',
     'developer_recovery_password_reset',
     'Password rotated and all active Super Admin sessions revoked via authenticated SQL console.'
   );
   ```
3. Never set `public.platform_initialization.initialized = false` in production unless intentionally decommissioning and wiping the `platform_admins` table during a controlled rebuild.
