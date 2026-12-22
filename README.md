# Prowider — Lead Generation & Automatic Distribution System

Full-stack lead generation and automated distribution platform built with **React + Vite + Express (`server.ts`)** and **PostgreSQL (Cloud SQL) via Drizzle ORM**.

## Features

- **Customer Enquiry Form (`/request-service`)**: Validated public intake form with database-level duplicate prevention per `(mobile_number, service_id)`.
- **Automatic Lead Distribution**: Transactional allocation delivering every lead to **exactly 3 providers** following mandatory rules and persistent round-robin rotation:
  - **Service 1**: Provider 1 (mandatory) + 2 rotating from Providers 2, 3, 4.
  - **Service 2**: Provider 5 (mandatory) + 2 rotating from Providers 6, 7, 8.
  - **Service 3**: Providers 1 & 4 (mandatory) + 1 rotating from Providers 2, 3, 5, 6, 7, 8.
  - If any mandatory provider is inactive or quota-exhausted (or fewer than 3 eligible providers exist), the lead is saved as `pending_allocation` with an explicit reason instead of violating rules.
- **Provider Dashboard (`/dashboard`)**: All 8 providers in a common real-time dashboard with search, service filter, pagination, quotas, pending allocations, and notification statuses.
- **Automatic Real-Time Updates**: Server-Sent Events (`/api/events`) push updates instantly to open dashboard tabs without page refreshes.
- **Subscription & Verified Payment Webhooks**:
  - `POST /api/subscribe` creates a pending payment record (never activates on frontend response).
  - `POST /api/webhook/payment-success` validates HMAC-SHA256 signatures via `x-webhook-signature`, prevents duplicate event processing (`payment_webhook_events.event_id` unique constraint + `quota_reset_applied` guard), handles failed payments, and logs immutable webhook history.
- **Protected Testing Panel (`/test-tools`)**: Gated behind Google Sign-In or an admin passcode (set via `TEST_TOOLS_PASSCODE` or one-time first-run claim stored scrypt-hashed in PostgreSQL). Includes 1 / 10 / 20 simultaneous lead generators, webhook simulation (success, failed, duplicate, invalid signature), provider active/inactive toggles, pending allocation retry, and failed notification retry.

## Database Design (PostgreSQL)

- `services` — Service definitions with `mandatory_provider_ids` and `pool_provider_ids` (JSONB).
- `providers` — 8 providers with `monthly_quota` (10), `leads_used`, `is_active`, and `subscription_status`.
- `provider_services` — Many-to-many service eligibility map with unique `(provider_id, service_id)`.
- `allocation_state` — Persistent `last_rotated_provider_id` and `rotation_cursor` per service (survives restarts).
- `leads` — Enquiries with `UNIQUE (mobile_number, service_id)` preventing concurrent duplicate submissions.
- `lead_assignments` — Provider deliveries with `UNIQUE (lead_id, provider_id)`, role, and notification retry state.
- `subscription_payments` — Pending/succeeded/failed records with `payment_ref` unique constraint and `quota_reset_applied` guard.
- `payment_webhook_events` — Audit log with `event_id` unique constraint preventing replay attacks.
- `users` & `app_settings` — Firebase Admin role mapping and scrypt-hashed passcode setting.

## Concurrency & Reliability

Every enquiry creation and allocation runs inside a single PostgreSQL transaction protected by:
1. `pg_advisory_xact_lock(777001)` to serialize allocation rotation and quota decisions cleanly across concurrent requests.
2. `UNIQUE (mobile_number, service_id)` and `UNIQUE (lead_id, provider_id)` database constraints.
3. Conditional atomic quota updates (`WHERE leads_used < monthly_quota AND is_active = true`) so no provider can exceed 10 leads/month.
4. Rollback on any invariant failure so partial allocations never commit.

## Environment Variables

See `.env.example` for `PAYMENT_WEBHOOK_SECRET`, `TEST_TOOLS_PASSCODE`, and `ADMIN_EMAIL`. Database credentials are provided via structured `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` (and `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` for Drizzle schema pushes).

## Scripts

- `npm run dev` — Start Express + Vite full-stack server on port 3000.
- `npm run build` — Build frontend bundle into `dist/`.
- `npm start` — Run server.
- `npm run lint` — TypeScript check.
- `npx --yes tsx --test src/lib/allocation.test.ts` — Run allocation rule unit tests.
- `npx --yes tsx --test src/lib/webhook.test.ts` — Run webhook signature unit tests.

## Core API Endpoints

- `GET /api/services` — List services and persisted rotation cursors.
- `POST /api/enquiries` — Submit and atomically distribute a customer enquiry.
- `GET /api/dashboard?search=&serviceId=&page=&pageSize=` — Fetch all 8 providers, leads, pending allocations, and failed notifications.
- `GET /api/events` — Server-Sent Events stream for live dashboard updates.
- `POST /api/subscribe` — (Protected) Create a pending subscription payment.
- `POST /api/webhook/payment-success` — HMAC-verified gateway webhook callback.
- `POST /api/test-tools/generate-leads` — (Protected) Fire 1, 10, or 20 simultaneous enquiries.
- `POST /api/test-tools/simulate-webhook` — (Protected) Trigger valid, failed, duplicate, or invalid-signature webhook tests.
