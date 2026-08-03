# ledgerpro

An accounting and invoicing API. It issues invoices, takes payments against them, records every
movement in a double-entry ledger, routes expenses through an approval chain, and converts
between currencies at stored rates.

**Nobody wrote this code.** It was compiled from [`SPEC.md`](SPEC.md) — 130 lines of markdown —
by [Forgx](https://forgx.dev). Read the spec first: everything below came out of it.

| | |
|---|---|
| **Input** | [`SPEC.md`](SPEC.md) — 130 lines |
| **Output** | 78 routes · 19 tables · 14 RLS policies · 8,274 lines |
| **Verified** | [`testing/RESULTS.md`](testing/RESULTS.md) — **251 / 255** assertions against a live Postgres |
| **Run it yourself** | `npm test` |

Three assertions fail and the reasons are published rather than hidden — see
[`testing/RESULTS.md`](testing/RESULTS.md). One hand-edit exists in this code; it is documented
in the same file.

## What's Included

| Feature | Details |
|---------|--------|
| Entities | 6 (account, customer, expense, invoice, payment, transaction) |
| Fields | 64 total |
| State Machines | 4 with 9 transitions |
| Auth | JWT + Row Level Security |
| Multi-tenant | Yes (tenant_id isolation) |
| Docs | API reference, guides, diagrams |

## ⚡ Quickstart (5 minutes)

### Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) project (free tier works)

### 1. Install dependencies

```bash
cd ledgerpro
npm install
```

### 2. Configure Supabase

Copy `.env.example` to `.env` and fill in your Supabase credentials:

```bash
cp .env.example .env
```

Get your credentials from:
- **Supabase Dashboard** → Project Settings → **API** (for URL + keys)
- **Supabase Dashboard** → Project Settings → **Database** (for connection string)

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=eyJ...
SUPABASE_SERVICE_ROLE_KEY=eyJ...
DATABASE_URL=postgresql://postgres:password@db.xxx.supabase.co:5432/postgres
JWT_SECRET=your-jwt-secret
```

### 3. Run migrations

```bash
npm run migrate
```

This creates all tables, RLS policies, and indexes in your Supabase database.

### 4. Start the server

```bash
npm start
```

Your API is now running at `http://localhost:3000` 🎉

## 📋 Entities

### Account

| Field | Type | Required |
|-------|------|----------|
| name | string | ✅ |
| account_type | number | ❌ |
| currency | string | ❌ |
| current_balance | decimal | ❌ |
| user_id | uuid | ❌ |
| metadata | jsonb | ❌ |

**States:** active → archived

**Transitions:**
- `archived`: active → archived (roles: admin)

### Customer

| Field | Type | Required |
|-------|------|----------|
| name | string | ✅ |
| email | string | ✅ |
| tax_id | uuid | ❌ |
| billing_address | string | ❌ |
| phone | text | ❌ |
| company | text | ❌ |
| avatar_url | text | ❌ |
| lifetime_value | text | ❌ |
| last_contacted_at | timestamp | ❌ |
| notes | text | ❌ |
| metadata | jsonb | ❌ |

### Expense

| Field | Type | Required |
|-------|------|----------|
| description | text | ❌ |
| category | string | ❌ |
| vendor | string | ❌ |
| amount | decimal | ❌ |
| currency | string | ❌ |
| expense_date | datetime | ❌ |
| receipt_key | string | ❌ |
| submitted_by | string | ❌ |
| title | text | ❌ |
| receipt_url | text | ❌ |
| approved_by_id | uuid | ❌ |
| approved_at | timestamp | ❌ |
| rejected_reason | text | ❌ |
| metadata | jsonb | ❌ |
| debit_account_id | uuid | ❌ |
| credit_account_id | uuid | ❌ |

**States:** submitted → approved → rejected → reimbursed

**Transitions:**
- `approved`: submitted → approved (roles: admin)
- `reimbursed`: approved → reimbursed (roles: admin)
- `reject`: submitted, approved → rejected (roles: admin)

### Invoice

| Field | Type | Required |
|-------|------|----------|
| customer_id | uuid | ✅ |
| invoice_number | number | ❌ |
| amount | decimal | ❌ |
| currency | string | ❌ |
| issue_date | datetime | ❌ |
| due_date | datetime | ❌ |
| notes | text | ❌ |
| workspace_id | uuid | ❌ |
| status | text | ❌ |
| paid_at | timestamp | ❌ |
| metadata | jsonb | ❌ |

**States:** draft → sent → paid → overdue → void

**Transitions:**
- `sent`: draft → sent (roles: admin)
- `paid`: sent → paid (roles: admin)
- `void`: draft, sent → void (roles: admin)

### Payment

| Field | Type | Required |
|-------|------|----------|
| invoice_id | uuid | ✅ |
| amount | decimal | ❌ |
| currency | string | ❌ |
| method | string | ❌ |
| paid_at | datetime | ❌ |
| reference | string | ❌ |
| description | text | ❌ |
| refunded_at | timestamp | ❌ |
| refund_reason | text | ❌ |
| metadata | jsonb | ❌ |

### Transaction

| Field | Type | Required |
|-------|------|----------|
| description | text | ❌ |
| reference | string | ❌ |
| debit_account_id | uuid | ❌ |
| credit_account_id | uuid | ❌ |
| amount | decimal | ❌ |
| currency | string | ❌ |
| transaction_date | datetime | ❌ |
| account_id | uuid | ❌ |
| type | text | ❌ |
| metadata | jsonb | ❌ |

**States:** draft → posted → voided

**Transitions:**
- `posted`: draft → posted (roles: admin)
- `voided`: posted → voided (roles: admin)

## 🔌 API Endpoints

### Account

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/accounts` | List all |
| GET | `/api/accounts/:id` | Get by ID |
| POST | `/api/accounts` | Create |
| PUT | `/api/accounts/:id` | Update |
| DELETE | `/api/accounts/:id` | Delete |
| PATCH | `/api/accounts/:id/transition` | Change state — body: `{"action": "<archived>"}` |

Valid `action` values for account: `archived`.

### Customer

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/customers` | List all |
| GET | `/api/customers/:id` | Get by ID |
| POST | `/api/customers` | Create |
| PUT | `/api/customers/:id` | Update |
| DELETE | `/api/customers/:id` | Delete |

### Expense

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/expenses` | List all |
| GET | `/api/expenses/:id` | Get by ID |
| POST | `/api/expenses` | Create |
| PUT | `/api/expenses/:id` | Update |
| PATCH | `/api/expenses/:id/transition` | Change state — body: `{"action": "<approved\|reimbursed\|reject>"}` |

Valid `action` values for expense: `approved`, `reimbursed`, `reject`.

### Invoice

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/invoices` | List all |
| GET | `/api/invoices/:id` | Get by ID |
| POST | `/api/invoices` | Create |
| PUT | `/api/invoices/:id` | Update |
| DELETE | `/api/invoices/:id` | Delete |
| PATCH | `/api/invoices/:id/transition` | Change state — body: `{"action": "<sent\|paid\|void>"}` |

Valid `action` values for invoice: `sent`, `paid`, `void`.

### Payment

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/payments` | List all |
| GET | `/api/payments/:id` | Get by ID |
| POST | `/api/payments` | Create |

### Transaction

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/transactions` | List all |
| GET | `/api/transactions/:id` | Get by ID |
| POST | `/api/transactions` | Create |
| PUT | `/api/transactions/:id` | Update |
| PATCH | `/api/transactions/:id/transition` | Change state — body: `{"action": "<posted\|voided>"}` |

Valid `action` values for transaction: `posted`, `voided`.

## 🚀 Deploy

### Railway

```bash
npx @railway/cli login
npx @railway/cli init
npx @railway/cli up
```

### Docker

```bash
docker compose up -d
```

### Vercel (Serverless)

Add a `vercel.json` and deploy with `npx vercel`.

## 📖 Full Documentation

See the `docs/` folder for comprehensive guides.

---

*Generated by Backend Factory*
