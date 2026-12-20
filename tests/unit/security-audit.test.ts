import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeCsvCell } from '../../src/lib/csvExport.ts';
import { computeQueueIntegrityTag, isOfflineSaleIntact, type QueuedOfflineSale } from '../../src/lib/offlineQueue.ts';
import {
  canApproveOverride,
  canManagerApproveLimit,
  hasPermission,
  INDUSTRY_DEFAULT_MODULES,
  isTenantRole,
} from '../../shared/permissions.ts';
import {
  CreateTenantSchema,
  StrongPasswordSchema,
  TenantRoleSchema,
} from '../../shared/validation.ts';
import {
  base32Decode,
  checkLockout,
  clearLockout,
  computeHotp,
  createServerTotpEnrollment,
  decryptPendingSignup,
  deletePendingSignup,
  encryptPendingSignup,
  getPendingSignup,
  hashSecretScrypt,
  recordLockoutFailure,
  signHmacEnvelope,
  storePendingSignup,
  verifyHmacEnvelope,
  verifySecretScrypt,
  verifyServerTotpForUser,
} from '../../server/securityHelpers.ts';

describe('CSV export formula injection protection', () => {
  it('neutralizes formula prefixes and leading-space formulas', () => {
    assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(escapeCsvCell('+1+1'), "'+1+1");
    assert.equal(escapeCsvCell('-2*3'), "'-2*3");
    assert.equal(escapeCsvCell('@cmd'), "'@cmd");
    assert.equal(escapeCsvCell('  =HYPERLINK("http://evil")'), `"'  =HYPERLINK(""http://evil"")"`);
    assert.equal(escapeCsvCell('\t=1'), `'\t=1`);
  });

  it('preserves ordinary text and quotes commas properly', () => {
    assert.equal(escapeCsvCell('Brookside Milk 500ml'), 'Brookside Milk 500ml');
    assert.equal(escapeCsvCell('Nairobi, Kenya'), '"Nairobi, Kenya"');
    assert.equal(escapeCsvCell(1250), '1250');
  });
});

describe('Role-based access control and schema alignment', () => {
  it('prevents business_admin from managing owner-only settings', () => {
    assert.equal(hasPermission('owner', 'settings.manage'), true);
    assert.equal(hasPermission('business_admin', 'settings.manage'), false);
    assert.equal(hasPermission('business_admin', 'employees.manage'), true);
  });

  it('restricts cashier from privileged operations', () => {
    assert.equal(hasPermission('cashier', 'sales.create'), true);
    assert.equal(hasPermission('cashier', 'refunds.approve'), false);
    assert.equal(hasPermission('cashier', 'products.manage'), false);
    assert.equal(hasPermission('cashier', 'products.view_cost'), false);
    assert.equal(hasPermission('cashier', 'settings.manage'), false);
    assert.equal(canApproveOverride('cashier'), false);
    assert.equal(canApproveOverride('stock_controller'), false);
    assert.equal(canApproveOverride('accountant'), false);
    assert.equal(canApproveOverride('supervisor'), true);
  });

  it('validates tenant roles strictly and blocks platform_admin escalation', () => {
    assert.equal(isTenantRole('cashier'), true);
    assert.equal(isTenantRole('platform_admin'), false);
    assert.equal(isTenantRole('superadmin'), false);
    assert.equal(TenantRoleSchema.safeParse('platform_admin').success, false);
    assert.equal(TenantRoleSchema.safeParse('owner').success, true);
  });

  it('enforces manager refund and discount limits', () => {
    const ok = canManagerApproveLimit('supervisor', 50000, 10, 'refund', 25000, 0);
    assert.equal(ok.allowed, true);
    const blockedRefund = canManagerApproveLimit('supervisor', 50000, 10, 'refund', 60000, 0);
    assert.equal(blockedRefund.allowed, false);
    const blockedDisc = canManagerApproveLimit('supervisor', 50000, 10, 'custom_discount', 1000, 25);
    assert.equal(blockedDisc.allowed, false);
  });

  it('keeps CreateTenantSchema.industry aligned with INDUSTRY_DEFAULT_MODULES', () => {
    for (const industry of Object.keys(INDUSTRY_DEFAULT_MODULES)) {
      const res = CreateTenantSchema.safeParse({
        name: 'Test Store',
        industry,
      });
      assert.equal(res.success, true, `industry "${industry}" should be accepted`);
    }
  });
});

describe('Password strength validation', () => {
  it('accepts strong passwords and rejects weak passwords', () => {
    assert.equal(StrongPasswordSchema.safeParse('Str0ng!Pass#26').success, true);
    assert.equal(StrongPasswordSchema.safeParse('Abcdefghij1').success, true);
    assert.equal(StrongPasswordSchema.safeParse('short1!A').success, false);
    assert.equal(StrongPasswordSchema.safeParse('alllowercasepassword').success, false);
    assert.equal(StrongPasswordSchema.safeParse('1234567890').success, false);
  });
});

describe('HMAC envelopes, scrypt PIN hashing, and lockouts', () => {
  it('signs, verifies, and rejects tampered or expired envelopes', () => {
    const secret = 'test-signing-secret-with-plenty-of-entropy';
    const token = signHmacEnvelope(
      { tenantId: 'biz_1', role: 'cashier', expiresAtIso: new Date(Date.now() + 60_000).toISOString() },
      secret,
    );
    const verified = verifyHmacEnvelope<{ tenantId: string; role: string }>(token, secret);
    assert.equal(verified.valid, true);
    if (verified.valid) assert.equal(verified.payload.role, 'cashier');

    // Tamper with payload segment
    const [, sig] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ tenantId: 'biz_1', role: 'owner', expiresAtIso: new Date(Date.now() + 60_000).toISOString() }),
      'utf8',
    ).toString('base64url');
    assert.deepEqual(verifyHmacEnvelope(`${forgedPayload}.${sig}`, secret), {
      valid: false,
      reason: 'invalid_token',
    });

    // Expired token
    const expiredToken = signHmacEnvelope(
      { tenantId: 'biz_1', expiresAtIso: new Date(Date.now() - 1_000).toISOString() },
      secret,
    );
    assert.deepEqual(verifyHmacEnvelope(expiredToken, secret), {
      valid: false,
      reason: 'expired_token',
    });
  });

  it('hashes and verifies PINs using scrypt with constant-time comparison', () => {
    const { salt, hash } = hashSecretScrypt('4829');
    assert.equal(verifySecretScrypt('4829', salt, hash), true);
    assert.equal(verifySecretScrypt('4828', salt, hash), false);
    assert.equal(verifySecretScrypt('4829', salt, 'deadbeef'), false);
  });

  it('locks out after repeated failures and clears on success', () => {
    const key = 'test_lockout_unit';
    clearLockout(key);
    assert.equal(checkLockout(key, 1000).locked, false);
    for (let i = 0; i < 4; i += 1) {
      assert.equal(recordLockoutFailure(key, 5, 30_000, 1000), false);
    }
    assert.equal(recordLockoutFailure(key, 5, 30_000, 1000), true);
    assert.equal(checkLockout(key, 2000).locked, true);
    assert.equal(checkLockout(key, 32_000).locked, false);
    clearLockout(key);
  });
});

describe('Server-side TOTP 2FA verification and lockout', () => {
  it('validates real RFC 6238 code, consumes single-use backup code, and locks after 5 failures', () => {
    const userId = 'user_2fa_audit_test';
    const enrolled = createServerTotpEnrollment(userId, 'owner@example.com');
    const nowMs = 1_750_000_000_000;
    const step = Math.floor(nowMs / 30_000);
    const liveCode = computeHotp(base32Decode(enrolled.secretBase32), step);

    assert.deepEqual(verifyServerTotpForUser(userId, liveCode, nowMs), {
      verified: true,
      method: 'totp',
    });

    const firstBackup = enrolled.backupCodes[0];
    assert.deepEqual(verifyServerTotpForUser(userId, firstBackup, nowMs), {
      verified: true,
      method: 'backup_code',
    });
    // Single-use enforcement: reusing the same backup code must fail
    assert.deepEqual(verifyServerTotpForUser(userId, firstBackup, nowMs), {
      verified: false,
      reason: 'invalid',
    });

    // Already had 1 failure above; 4 more failures trigger lockout
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(verifyServerTotpForUser(userId, '000000', nowMs), {
        verified: false,
        reason: 'invalid',
      });
    }
    const locked = verifyServerTotpForUser(userId, '000000', nowMs);
    assert.equal(locked.verified, false);
    if (!locked.verified) {
      assert.equal(locked.reason, 'locked');
      assert.equal(locked.retryAfterSeconds, 300);
    }
  });

  it('rejects un-enrolled users regardless of submitted code', () => {
    assert.deepEqual(verifyServerTotpForUser('never_enrolled_user', '123456'), {
      verified: false,
      reason: 'not_enrolled',
    });
  });
});

describe('Offline queue tamper detection', () => {
  it('detects modified totals or item prices against integrity tag', () => {
    const baseSale: QueuedOfflineSale = {
      id: 'sale_1',
      tenantId: 'biz_1',
      receiptNo: 'R360-001',
      branchId: 'br_1',
      terminalId: 'term_1',
      cashierStaffId: 'staff_1',
      cashierName: 'Alice',
      subtotalCents: 10000,
      discountCents: 0,
      taxCents: 1600,
      totalCents: 11600,
      paymentMethod: 'cash',
      paymentStatus: 'paid_cash',
      cashTenderedCents: 12000,
      changeDueCents: 400,
      idempotencyKey: 'idem_1',
      items: [
        {
          productId: 'prod_1',
          sku: 'SKU-1',
          name: 'Sugar',
          quantity: 1,
          unitPriceCents: 10000,
          discountCents: 0,
          taxRatePct: 16,
          lineTotalCents: 11600,
        },
      ],
      itemCount: 1,
      queuedAtIso: '2026-12-19T12:00:00.000Z',
    };

    const tagged: QueuedOfflineSale = {
      ...baseSale,
      integrityTag: computeQueueIntegrityTag(baseSale),
    };
    assert.equal(isOfflineSaleIntact(tagged), true);

    const tamperedTotal: QueuedOfflineSale = { ...tagged, totalCents: 100 };
    assert.equal(isOfflineSaleIntact(tamperedTotal), false);

    const tamperedItem: QueuedOfflineSale = {
      ...tagged,
      items: [{ ...tagged.items[0], unitPriceCents: 1 }],
    };
    assert.equal(isOfflineSaleIntact(tamperedItem), false);
  });
});

describe('OTP-first pending signup staging', () => {
  it('encrypts, decrypts, rejects tampered or expired tokens, and prevents cross-email reuse', () => {
    const nowMs = 1_750_000_000_000;
    const email = 'newowner@example.com';
    deletePendingSignup(email);

    const token = encryptPendingSignup({
      email,
      password: 'Str0ng!Pass#26',
      fullName: 'Jane Owner',
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + 15 * 60_000,
    });
    assert.equal(token.includes('Str0ng!Pass#26'), false);

    const decrypted = decryptPendingSignup(token, nowMs + 1000);
    assert.equal(decrypted?.email, email);
    assert.equal(decrypted?.fullName, 'Jane Owner');

    // Tamper with ciphertext segment
    const [iv, tag, data] = token.split('.');
    const flipped = data[0] === 'A' ? `B${data.slice(1)}` : `A${data.slice(1)}`;
    assert.equal(decryptPendingSignup(`${iv}.${tag}.${flipped}`, nowMs + 1000), null);

    // Expired token
    assert.equal(decryptPendingSignup(token, nowMs + 16 * 60_000), null);

    // Cross-email cookie lookup must fail
    assert.equal(getPendingSignup('other@example.com', token, nowMs + 1000), null);

    // Store & delete cycle
    const cookieTok = storePendingSignup(
      {
        email,
        password: 'Str0ng!Pass#26',
        fullName: 'Jane Owner',
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + 15 * 60_000,
      },
      nowMs,
    );
    assert.equal(getPendingSignup(email, undefined, nowMs + 1000)?.email, email);
    deletePendingSignup(email);
    // Still recoverable from matching encrypted cookie if server restarted, but not without it
    assert.equal(getPendingSignup(email, undefined, nowMs + 1000), null);
    assert.equal(getPendingSignup(email, cookieTok, nowMs + 1000)?.email, email);
  });
});
