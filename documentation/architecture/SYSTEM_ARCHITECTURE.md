# Retail360 — Phase 1 Architecture & Deployment Specification

## 1. Current Cloud Sandbox vs. Target Self-Hosted Stack
This repository delivers **live running software** in the cloud preview environment alongside **production-ready PostgreSQL & Docker migration blueprints**:

| Layer | Live Preview Implementation | Target Self-Hosted Production |
| --- | --- | --- |
| Frontend & Portals | React 19 + TypeScript + Tailwind v4 | React 19 + Tauri 2 Desktop (Win 10/11, Linux, macOS) |
| Cloud Persistence | Cloud Firestore with hardened RBAC rules (`firestore.rules`) | PostgreSQL 16 + RLS (`database/migrations/001_initial_schema.sql`) |
| Offline Storage | Browser-local idempotent outbox (`src/lib/offlineQueue.ts`) | Encrypted SQLite via SQLCipher + OS Keyring |
| API & Security | Express (`server.ts`) with `scrypt` PIN hashing, rate limits, Zod | Node.js + NestJS + Redis queues |
| Integrations | Live env-gated M-Pesa Daraja & KRA eTIMS endpoints (no fakes) | Daraja OAuth + webhook callback + KRA VSCU/OSCU |

## 2. Three Separate Authentication Environments
1. **Platform Administration Portal**: Verified Google sign-in restricted to `/admins/{uid}` or bootstrapped owner email (`email_verified == true`). Governs tenant registration, lifecycle status, subscriptions, platform security audit logs, and **time-limited documented support grants** (no automatic access to business financial records).
2. **Business Back-Office Portal**: Verified Google sign-in scoped strictly to businesses where the user owns the tenant or holds an active membership role. Manages branches, employees (server-hashed 4–6 digit PINs), terminals (remotely revocable), products, stock movements, customers, suppliers, expenses, reports, and audit logs.
3. **POS Terminal Mode**: Requires an active (non-revoked) registered terminal + individual employee PIN verification via server-side salted `scrypt` (`/api/security/verify-pin`). Never uses shared cashier accounts. Restricted operations trigger single-use, expiring Manager Overrides logged immutably for both approved and rejected decisions.

## 3. Financial Integrity Rules
- All monetary values in the live app are stored as **exact integer minor units (KES cents)** and computed using `decimal.js`.
- PostgreSQL DDL uses `NUMERIC(14,2)` with `CHECK (grand_total = subtotal - discount_total + tax_total)`.
- Completed `sales`, `refunds`, `stockMovements`, `managerOverrides`, `auditLogs`, and `platformAuditLogs` are **append-only** (no updates or deletes allowed in Firestore rules or Postgres triggers).
- Unverified online payments (`mpesa_stk`, `card`) are blocked by both client and security rules from being written as `paid_cash` or `verified`.

## 4. Required External Credentials (Not Pre-Populated)
To enable live Kenyan payment & tax calls, configure these secrets in your deployment environment:
- **M-Pesa Daraja**: `MPESA_ENV`, `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, `MPESA_PASSKEY`, `MPESA_CALLBACK_URL`
- **KRA eTIMS**: `KRA_ETIMS_BASE_URL`, `KRA_ETIMS_TIN`, `KRA_ETIMS_BRANCH_ID`, `KRA_ETIMS_CMC_KEY`
- **Offline Envelope Signing**: `OFFLINE_SIGNING_SECRET` (optional; falls back to ephemeral random key if unset)
