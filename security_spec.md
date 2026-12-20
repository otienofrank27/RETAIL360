# Retail360 Phase 0 Security Specification

## 1. Data Invariants
1. **Default-Deny Baseline**: Every Firestore path not explicitly matched is rejected by `match /{document=**} { allow read, write: if false; }`.
2. **Verified Identity Gate**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Strict Multi-Tenant Isolation**: Subcollection operations under `/tenants/{tenantId}/...` verify active membership in `/tenants/{tenantId}/members/{request.auth.uid}` (or verified `ownerUid` on `/tenants/{tenantId}`).
4. **Platform Admin Separation**: Platform administrators manage tenant lifecycle, subscriptions, and platform audit logs, and **do not** gain automatic unrestricted access to tenant sales, expenses, or financial ledgers.
5. **Financial Immutability**: `sales`, `refunds`, `stockMovements`, `managerOverrides`, `auditLogs`, and `platformAuditLogs` are strictly append-only (`allow update, delete: if false;`). Reversals create new `refunds` documents.
6. **Zero Client Timestamp Forgery**: `createdAt` on create and `updatedAt` on update must equal `request.time`.
7. **Exact Key Allowlisting**: Every entity validation helper checks `hasAll` and `hasOnly` on create, and every update branch checks `affectedKeys().hasOnly(...)`.
8. **No Plaintext Credentials**: `staff` stores only `pinSalt` and `pinHash` (salted `scrypt` digest). No password or PIN plaintext field is allowed in Firestore.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Admin Email Spoof**: User with `email == 'sharlletmev@gmail.com'` and `email_verified == false` tries to list `/tenants` -> **DENY**.
2. **Cross-Tenant Sale Injection**: Member of `tenant_a` attempts `create` on `/tenants/tenant_b/sales/s1` -> **DENY**.
3. **Shadow Field Privilege Escalation**: Member updates `/users/{uid}` adding `{ isPlatformAdmin: true }` -> **DENY**.
4. **Self-Assigned Owner Role**: Cashier updates `/tenants/{tid}/members/{uid}` changing `role` to `'owner'` -> **DENY**.
5. **Sale Tampering / Deletion**: Owner attempts `update` or `delete` on `/tenants/{tid}/sales/{saleId}` -> **DENY**.
6. **Audit Log Erasure**: Admin attempts `delete` on `/tenants/{tid}/auditLogs/{logId}` -> **DENY**.
7. **Oversized Document ID Poisoning**: Client writes to `/tenants/{tid}/products/` with 200-char ID or invalid characters -> **DENY**.
8. **Backdated Timestamp Forgery**: Client sets `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> **DENY**.
9. **Blanket User PII Read**: Authenticated non-owner attempts `get` on `/users/{otherUid}` -> **DENY**.
10. **Negative Price / Float Poisoning**: Product create sends `unitPriceCents: -500` or `unitPriceCents: 12.34` -> **DENY**.
11. **Unverified M-Pesa Auto-Paid Forgery**: Creating a sale with `paymentMethod: 'mpesa_stk'` and `paymentStatus: 'paid_cash'` -> **DENY**.
12. **Plaintext PIN Injection**: Creating a staff record containing an extra `pin: "1234"` shadow field -> **DENY**.
