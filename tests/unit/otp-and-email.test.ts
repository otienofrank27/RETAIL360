import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  RESET_GRANT_TTL_MS,
  consumeResetGrant,
  createInMemoryOtpStore,
  generateSixDigitOtp,
  hashOtpCode,
  issueOtp,
  verifyOtp,
  verifyOtpHash,
} from '../../server/otpService.ts';
import {
  buildPasswordResetOtpEmail,
  buildVerificationOtpEmail,
} from '../../server/email.ts';

describe('OTP generation and hashing', () => {
  it('generates zero-padded 6-digit numeric OTP codes', () => {
    for (let i = 0; i < 100; i++) {
      const code = generateSixDigitOtp();
      assert.match(code, /^\d{6}$/);
    }
  });

  it('hashes with unique salt and verifies in constant time', () => {
    const first = hashOtpCode('042819');
    const second = hashOtpCode('042819');
    assert.notEqual(first.salt, second.salt);
    assert.notEqual(first.hash, second.hash);
    assert.notEqual(first.hash, '042819');
    assert.equal(verifyOtpHash('042819', first.salt, first.hash), true);
    assert.equal(verifyOtpHash('042818', first.salt, first.hash), false);
    assert.equal(verifyOtpHash('42819', first.salt, first.hash), false);
    assert.equal(verifyOtpHash('abcdef', first.salt, first.hash), false);
  });
});

describe('OTP lifecycle and security controls', () => {
  it('enforces 60-second resend cooldown and invalidates previous codes on reissue', async () => {
    const store = createInMemoryOtpStore();
    const baseMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    const first = await issueOtp(store, {
      email: 'Owner@Shop.ke ',
      userId: 'user-1',
      purpose: 'email_verification',
      nowMs: baseMs,
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const tooSoon = await issueOtp(store, {
      email: 'owner@shop.ke',
      userId: 'user-1',
      purpose: 'email_verification',
      nowMs: baseMs + 15_000,
    });
    assert.equal(tooSoon.ok, false);
    if (!tooSoon.ok) {
      assert.equal(tooSoon.reason, 'cooldown');
      assert.equal(tooSoon.retryAfterSeconds, 45);
    }

    const second = await issueOtp(store, {
      email: 'owner@shop.ke',
      userId: 'user-1',
      purpose: 'email_verification',
      nowMs: baseMs + OTP_RESEND_COOLDOWN_MS,
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;

    // Old code must no longer work when a new one is issued
    if (first.code !== second.code) {
      const oldVerify = await verifyOtp(store, {
        email: 'owner@shop.ke',
        purpose: 'email_verification',
        code: first.code,
        nowMs: baseMs + OTP_RESEND_COOLDOWN_MS + 1_000,
      });
      assert.equal(oldVerify.ok, false);
    }

    const validVerify = await verifyOtp(store, {
      email: 'owner@shop.ke',
      purpose: 'email_verification',
      code: second.code,
      nowMs: baseMs + OTP_RESEND_COOLDOWN_MS + 2_000,
    });
    assert.equal(validVerify.ok, true);
  });

  it('stores only a hash and enforces single-use verification', async () => {
    const store = createInMemoryOtpStore();
    const baseMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    const issued = await issueOtp(store, {
      email: 'cashier@shop.ke',
      userId: 'user-2',
      purpose: 'email_verification',
      nowMs: baseMs,
    });
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const stored = await store.getLatest('cashier@shop.ke', 'email_verification');
    assert.ok(stored);
    assert.notEqual(stored.codeHash, issued.code);
    assert.ok(stored.codeSalt.length >= 16);

    const firstUse = await verifyOtp(store, {
      email: 'cashier@shop.ke',
      purpose: 'email_verification',
      code: ` ${issued.code.slice(0, 3)} ${issued.code.slice(3)} `,
      nowMs: baseMs + 5_000,
    });
    assert.equal(firstUse.ok, true);

    const replay = await verifyOtp(store, {
      email: 'cashier@shop.ke',
      purpose: 'email_verification',
      code: issued.code,
      nowMs: baseMs + 6_000,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) {
      assert.equal(replay.reason, 'not_found');
    }
  });

  it('rejects OTPs after 10-minute expiration window', async () => {
    const store = createInMemoryOtpStore();
    const baseMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    const issued = await issueOtp(store, {
      email: 'late@shop.ke',
      userId: 'user-3',
      purpose: 'email_verification',
      nowMs: baseMs,
    });
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const expired = await verifyOtp(store, {
      email: 'late@shop.ke',
      purpose: 'email_verification',
      code: issued.code,
      nowMs: baseMs + OTP_TTL_MS + 1,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) {
      assert.equal(expired.reason, 'expired');
    }
  });

  it('locks out after max failed attempts to stop brute-force guessing', async () => {
    const store = createInMemoryOtpStore();
    const baseMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    const issued = await issueOtp(store, {
      email: 'target@shop.ke',
      userId: 'user-4',
      purpose: 'email_verification',
      nowMs: baseMs,
    });
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const wrongCode = issued.code === '000000' ? '111111' : '000000';

    for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt++) {
      const res = await verifyOtp(store, {
        email: 'target@shop.ke',
        purpose: 'email_verification',
        code: wrongCode,
        nowMs: baseMs + attempt * 1_000,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, 'invalid');
        assert.equal(res.remainingAttempts, OTP_MAX_ATTEMPTS - attempt);
      }
    }

    const lockout = await verifyOtp(store, {
      email: 'target@shop.ke',
      purpose: 'email_verification',
      code: wrongCode,
      nowMs: baseMs + OTP_MAX_ATTEMPTS * 1_000,
    });
    assert.equal(lockout.ok, false);
    if (!lockout.ok) {
      assert.equal(lockout.reason, 'too_many_attempts');
      assert.equal(lockout.remainingAttempts, 0);
    }

    // Even the correct code is rejected once locked
    const afterLock = await verifyOtp(store, {
      email: 'target@shop.ke',
      purpose: 'email_verification',
      code: issued.code,
      nowMs: baseMs + (OTP_MAX_ATTEMPTS + 1) * 1_000,
    });
    assert.equal(afterLock.ok, false);
  });

  it('issues a single-use, expiring password reset grant after verifying reset OTP', async () => {
    const store = createInMemoryOtpStore();
    const baseMs = Date.UTC(2026, 11, 19, 12, 0, 0);

    const issued = await issueOtp(store, {
      email: 'reset@shop.ke',
      userId: 'user-5',
      purpose: 'password_reset',
      nowMs: baseMs,
    });
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const verified = await verifyOtp(store, {
      email: 'reset@shop.ke',
      purpose: 'password_reset',
      code: issued.code,
      nowMs: baseMs + 5_000,
    });
    assert.equal(verified.ok, true);
    if (!verified.ok) return;
    assert.ok(verified.resetGrant);

    const badGrant = await consumeResetGrant(store, {
      email: 'reset@shop.ke',
      resetGrant: 'wrong-grant',
      nowMs: baseMs + 10_000,
    });
    assert.equal(badGrant.ok, false);

    const consumed = await consumeResetGrant(store, {
      email: 'reset@shop.ke',
      resetGrant: verified.resetGrant,
      nowMs: baseMs + 10_000,
    });
    assert.equal(consumed.ok, true);
    if (consumed.ok) {
      assert.equal(consumed.userId, 'user-5');
    }

    const reused = await consumeResetGrant(store, {
      email: 'reset@shop.ke',
      resetGrant: verified.resetGrant,
      nowMs: baseMs + 11_000,
    });
    assert.equal(reused.ok, false);

    // Also verify reset grant expiration
    const issued2 = await issueOtp(store, {
      email: 'reset-exp@shop.ke',
      userId: 'user-6',
      purpose: 'password_reset',
      nowMs: baseMs,
    });
    assert.equal(issued2.ok, true);
    if (!issued2.ok) return;

    const verified2 = await verifyOtp(store, {
      email: 'reset-exp@shop.ke',
      purpose: 'password_reset',
      code: issued2.code,
      nowMs: baseMs + 1_000,
    });
    assert.equal(verified2.ok, true);
    if (!verified2.ok || !verified2.resetGrant) return;

    const expiredGrant = await consumeResetGrant(store, {
      email: 'reset-exp@shop.ke',
      resetGrant: verified2.resetGrant,
      nowMs: baseMs + 1_000 + RESET_GRANT_TTL_MS + 1,
    });
    assert.equal(expiredGrant.ok, false);
    if (!expiredGrant.ok) {
      assert.equal(expiredGrant.reason, 'expired');
    }
  });
});

describe('Resend OTP email templates', () => {
  it('verification email contains 6-digit code, escapes HTML, and contains zero links', () => {
    const msg = buildVerificationOtpEmail({
      fullName: 'Amina <script>alert(1)</script>',
      code: '739204',
      expiresMinutes: 10,
    });
    assert.match(msg.text, /739204/);
    assert.ok(!msg.html.includes('<script>'));
    assert.ok(msg.html.includes('&lt;script&gt;'));
    assert.doesNotMatch(msg.html, /<a\b|href=|https?:\/\//i);
    assert.doesNotMatch(msg.text, /https?:\/\//i);
    for (const digit of '739204') {
      assert.ok(msg.html.includes(`>${digit}</td>`));
    }
  });

  it('password reset email contains 6-digit code and contains zero links', () => {
    const msg = buildPasswordResetOtpEmail({ code: '104859', expiresMinutes: 10 });
    assert.match(msg.text, /104859/);
    assert.doesNotMatch(msg.html, /<a\b|href=|https?:\/\//i);
    assert.doesNotMatch(msg.text, /https?:\/\//i);
    for (const digit of '104859') {
      assert.ok(msg.html.includes(`>${digit}</td>`));
    }
  });
});
