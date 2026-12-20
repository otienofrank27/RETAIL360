import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildPlatformCookieHeader,
  decryptPlatformSecret,
  encryptPlatformSecret,
  hashOpaqueToken,
  validateSuperAdminPassword,
  verifyPlatformSetupToken,
} from '../../server/platformRoutes.ts';

test('Super Admin password policy enforces strong 12+ character mixed-class passwords', () => {
  assert.equal(validateSuperAdminPassword('Short1!').ok, false);
  assert.equal(validateSuperAdminPassword('alllowercase123!').ok, false);
  assert.equal(validateSuperAdminPassword('ALLUPPERCASE123!').ok, false);
  assert.equal(validateSuperAdminPassword('NoDigitsHereAtAll!').ok, false);
  assert.equal(validateSuperAdminPassword('NoSymbolHere12345').ok, false);
  assert.equal(validateSuperAdminPassword('Str0ng!DevKey#2026').ok, true);
});

test('one-time initialization credential verification fails closed when unset, short, mismatched, or invalidated', () => {
  const validToken = 'r360_init_7f9a2b4c8e1d60a3f5c9b2e4d8a1';
  assert.equal(verifyPlatformSetupToken(validToken, '', false).ok, false);
  assert.equal(verifyPlatformSetupToken(validToken, '', false).reason, 'not_configured');
  assert.equal(verifyPlatformSetupToken('short', 'short', false).reason, 'not_configured');
  assert.equal(verifyPlatformSetupToken('wrong_token_same_length_1234567890', validToken, false).reason, 'mismatch');
  assert.equal(verifyPlatformSetupToken(validToken, validToken, true).reason, 'invalidated');
  assert.equal(verifyPlatformSetupToken(validToken, validToken, false).ok, true);
});

test('platform AES-256-GCM secret encryption protects MFA secrets and detects tampering', () => {
  const mfaSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const encrypted = encryptPlatformSecret(mfaSecret);
  assert.notEqual(encrypted, mfaSecret);
  assert.equal(decryptPlatformSecret(encrypted), mfaSecret);

  const parts = encrypted.split('.');
  assert.equal(parts.length, 3);
  // Flip one character in ciphertext to confirm authentication tag rejects tampering
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${parts[2].endsWith('A') ? 'B' : 'A'}`;
  assert.equal(decryptPlatformSecret(tampered), null);
  assert.equal(decryptPlatformSecret('not-an-envelope'), null);
});

test('session cookie builder sets HttpOnly, Secure, SameSite=None, Partitioned and scoped Path', () => {
  const cookie = buildPlatformCookieHeader('r360_pa_sid', 'tok_abc123', 3600);
  assert.match(cookie, /^r360_pa_sid=tok_abc123;/);
  assert.match(cookie, /Path=\/api\/platform/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=None/);
  assert.match(cookie, /Partitioned/);
  assert.match(cookie, /Max-Age=3600/);

  const cleared = buildPlatformCookieHeader('r360_pa_sid', 'tok_abc123', 0);
  assert.match(cleared, /^r360_pa_sid=;/);
  assert.match(cleared, /Max-Age=0/);
});

test('opaque session tokens are stored exclusively as deterministic SHA-256 hashes', () => {
  const h1 = hashOpaqueToken('raw_secret_session_value');
  const h2 = hashOpaqueToken('raw_secret_session_value');
  const h3 = hashOpaqueToken('different_secret_value');
  assert.equal(h1.length, 64);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('migration 006 enforces singleton lock, RLS lockdown, and service_role-only claim RPC', () => {
  const sql = fs.readFileSync('supabase/migrations/006_platform_super_admin.sql', 'utf8');
  assert.match(sql, /id integer PRIMARY KEY CHECK \(id = 1\)/);
  assert.match(sql, /idx_platform_admins_single_initial/);
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /REVOKE ALL ON public\.platform_admins FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON public\.platform_initialization FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON public\.platform_sessions FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.claim_initial_super_admin/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.claim_initial_super_admin[\s\S]*TO service_role/);
});

test('frontend never references PLATFORM_SETUP_TOKEN or PLATFORM_ENCRYPTION_KEY values', () => {
  const envExample = fs.readFileSync('.env.example', 'utf8');
  assert.match(envExample, /^PLATFORM_SETUP_TOKEN=$/m);
  assert.match(envExample, /^PLATFORM_ENCRYPTION_KEY=$/m);
  assert.doesNotMatch(envExample, /VITE_PLATFORM_SETUP_TOKEN/);
  assert.doesNotMatch(envExample, /VITE_PLATFORM_ENCRYPTION_KEY/);

  const clientFiles = [
    'src/lib/platformClient.ts',
    'src/components/platform/PlatformSetupPage.tsx',
    'src/components/platform/PlatformLoginPage.tsx',
    'src/components/platform/PlatformDashboardPage.tsx',
  ];
  for (const file of clientFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /process\.env/);
    assert.doesNotMatch(content, /import\.meta\.env\.VITE_PLATFORM/);
    assert.doesNotMatch(content, /localStorage/);
    assert.doesNotMatch(content, /sessionStorage/);
  }
});
