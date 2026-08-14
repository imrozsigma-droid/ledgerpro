# Live verification suite

These are not unit tests. Every assertion below is a **real HTTP request against a running
server, backed by a real Postgres**, with a second tenant actively trying to reach the first
one's data. Where a rule says something must persist, the suite reads the database before and
after — a `200` on its own is never accepted as proof.

```bash
node testing/run.mjs                # everything
node testing/run.mjs tier2 tier5    # a subset
```

The runner boots the server itself, restarts it between suites (the auth rate limiter is
in-memory, so the next suite would otherwise die at signup), and **retries a suite once** if
the database drops the connection — a hosted Postgres does that under back-to-back load, and
it is an infrastructure blip, not a failure.

It also refuses to run against a server that has been up for more than two minutes. A stale
process left on the port once served an entire run against an old build and produced a
plausible, completely void result.

---

## Requirements

`.env` must contain a real `DATABASE_URL`. Two more matter:

| | |
|---|---|
| `DATABASE_URL` | the **application** role. After SEC-1 this is `forgx_app`, which cannot bypass row-level security. |
| `MIGRATION_DATABASE_URL` | the **privileged** role, used for migrations and for test fixtures. |

Fixtures need the privileged URL because they insert users with no tenant context bound, and
RLS correctly rejects that. A suite pointed at `DATABASE_URL` for seeding fails at signup and
looks like an application bug.

`AUTH_RATE_LIMIT_MAX` may be inflated from earlier work. Restore a sane value before judging
Tier 5b, or you will file a bug that does not exist.

---

## Tier 1 — foundation CRUD, roles, tenant isolation

**36 assertions · covers `accounts` and `customers`**

The two entities with no dependencies. Every role is exercised against every verb, and — more
importantly — **every role the spec does *not* grant is asserted to receive 403.** A suite that
only checks the happy path passes just as well against a backend with no authorisation at all.

### The permission matrix, taken from `specs/ledgerpro.md`

| Entity | create | read | update | delete | transition |
|---|---|---|---|---|---|
| `accounts` | admin | owner · admin · accountant · viewer | owner · admin | admin | owner · admin |
| `customers` | accountant · admin | owner · admin · accountant · viewer | accountant · admin | admin | *none declared* |

### Every assertion

**`accounts` — create (4)**

| # | Assertion | Expected |
|---:|---|---|
| 1 | `POST /api/accounts` as **admin** | 201 |
| 2 | `POST /api/accounts` as owner | **403** |
| 3 | `POST /api/accounts` as accountant | **403** |
| 4 | `POST /api/accounts` as viewer | **403** |

**`accounts` — read (6)**

| # | Assertion | Expected |
|---:|---|---|
| 5–8 | `GET /api/accounts` as owner, admin, accountant, viewer | 200 each |
| 9 | `GET /api/accounts` with **no cookie** | **401** |
| 10 | `GET /api/accounts/:id` as viewer | 200 |

**`accounts` — update (4)**

| # | Assertion | Expected |
|---:|---|---|
| 11 | `PUT /api/accounts/:id` as owner | 200 |
| 12 | `PUT /api/accounts/:id` as admin | 200 |
| 13 | `PUT /api/accounts/:id` as accountant | **403** |
| 14 | `PUT /api/accounts/:id` as viewer | **403** |

> Assertions 11 and 12 returned **400 for every role** until 2026-08-02. A generated hook set
> `ctx.input.tenant_id` before validation, and the validator then rejected `tenant_id` as
> immutable — the guard created the exact condition it existed to prevent. See RESULTS.md.

**`accounts` — transition and delete (4)**

| # | Assertion | Expected |
|---:|---|---|
| 15 | `PATCH /api/accounts/:id/transition` as owner (`active → archived`) | 200 |
| 16 | same as viewer | **403** |
| 17 | `DELETE /api/accounts/:id` as viewer | **403** |
| 18 | `DELETE /api/accounts/:id` as admin | 200 |

**`customers` — full cycle (15)**

| # | Assertion | Expected |
|---:|---|---|
| 19 | `POST /api/customers` as accountant | 201 |
| 20–21 | `POST /api/customers` as owner, viewer | **403** each |
| 22–25 | `GET /api/customers` as all four roles | 200 each |
| 26 | `GET /api/customers/:id` as viewer | 200 |
| 27–28 | `PUT /api/customers/:id` as accountant, admin | 200 each |
| 29–30 | `PUT /api/customers/:id` as owner, viewer | **403** each |
| 31 | `PATCH /api/customers/:id/transition` | **404 — the route must not exist** |
| 32 | `DELETE /api/customers/:id` as accountant | **403** |
| 33 | `DELETE /api/customers/:id` as admin | 200 |

> Assertion 31 is the one people leave out. The spec declares **no** `Status:` or `Workflow:`
> for `customers`, so a transition endpoint would be an invented state machine. Asserting its
> **absence** is how you catch a compiler that generates more than it was asked for.

**Tenant isolation (3)**

| # | Assertion | Expected |
|---:|---|---|
| 34 | Tenant B reads tenant A's account by id | **404** — not 403, which would confirm it exists |
| 35 | Tenant B reads tenant A's customer by id | **404** |
| 36 | Tenant B lists accounts | **empty** |

### Result

```
TIER 1: 36/36 passed
```

---

## Tier 2 — workflows, the money path, ledger, FX

**42 assertions · `transactions`, `invoices`, `payments`, `expenses`**

Where the bugs live. Every assertion here reads the database, because the failure that matters
is an endpoint that returns `200` and changes nothing.

Covers, from the spec: sequential reference numbers · double-entry posting (debit and credit
must move by the same amount) · a posted transaction becoming immutable · legal transitions
succeeding and illegal jumps rejected · payment currency matching the invoice · overpayment
rejected · an invoice flipping to `paid` when payments cover it · expense approval posting to
the ledger · separation of duties, so the accountant who raised an expense cannot approve it.

**The result worth reading:**

```
SPEC :95 approving an expense posts to the ledger  —  ledger 6→8, tx 1→2
```

Not a status code. The row counts before and after.

---

## Tier 3 — approvals, FX admin, audit, cron, export

**28 assertions**

The subsystems around the core: the approval queue (duplicate pending submission → 409,
approve and reject gated to admin), exchange-rate administration, live conversion with the
converted amount verified against the stored rate, a quote for an unpriced currency pair
returning 422 rather than crashing, and cross-tenant approval lookups returning nothing.

---

## Tier 4 — API surface

**No score, by design.** It asks a different question: not *"is the behaviour correct"* but
*"is every route reachable, correctly gated, and free of crashes"*.

For each of the 78 routes: does it exist, does the wrong role get 401/403, does bad input
produce a typed error rather than a stack trace. Where a route cannot succeed in this
environment — Drive upload fails on the service account's storage quota — the assertion is
that it **fails cleanly and says why**, which is a real property.

This tier exists because the others only touch endpoints someone already thought about. It is
what stops a suite from passing loudly against six routes out of seventy-eight.

---

## Tier 5 — security core

**45 assertions**

Two independent tenants are built, then the suite attacks.

Tenant isolation, including **whether a foreign UUID gets written into the other tenant's row**
— not just whether the request was refused. Row-level security: is the connecting role able to
bypass it, are the policies forced, and does an unfiltered query under tenant A's context
return tenant B's rows. Mass assignment — `tenant_id`, `user_id`, `role`, `current_balance`
sent on create, then read back from the database. Token forgery: `alg:none`, wrong secret,
expired, another tenant's valid token, a deleted user's token. SQL injection in string fields
and in `ORDER BY` / `limit` / `offset`. Money: negative, `1e308`, `NaN`.

**The two results that carry the page:**

```
application role : forgx_app   bypassrls = false
invoices in table: 59
visible to tenant: 2   — exactly its own
other tenants    : 0
```

```
10 simultaneous payments against one 100.00 invoice
  → exactly 1 accepted, 9 rejected 422
  → total paid 100.00
```

---

## Tier 5b — disclosure, enumeration, DoS, rate limiting

**22 assertions**

Error bodies leaking SQL, stack traces or table names · `X-Powered-By` · signup revealing that
an address is registered · login responding identically for a real and an unknown account ·
timing · `limit=999999` · `limit=-1` · a 12 MB body · deeply nested JSON · brute force reaching
429 · trailing-slash and case-variant paths not bypassing the limiter.

**Known failure:** signup returns `409 EMAIL_TAKEN`, which confirms an address is registered.
Closing it means signup stops issuing tokens and both outcomes become "check your inbox" — a
change to the auth contract of every backend. Recorded in RESULTS.md rather than hidden.

Check `AUTH_RATE_LIMIT_MAX` before judging this tier.

---

## Tier 5c — audit integrity, cron auth, idempotency, traversal, JWT

**34 assertions**

Security headers · CORS refusing to reflect an arbitrary `Origin` · `<script>` neutralised
while `Smith & Co — "Ltd"` survives intact · denied attempts appearing in the audit log · audit
endpoints being read-only · cron admin gated and `:name` traversal-safe · **an idempotency key
reused across tenants**, and replayed within one · `../` in path parameters and filenames · and
the JWT edge cases, including a soft-deleted user's token being rejected.

---

## Reading the output

Logs land in `testing/.testlogs/` — one file per tier, plus the server's own log for each run.
`COVERAGE.md` records which of the 78 routes were exercised and by which tier.

A failing assertion prints what it wanted and what it got:

```
FAIL  [200|400]  PUT /api/accounts/:id (admin)
```

Roughly a third of failures on any first run are the harness, not the backend. Reproduce in
isolation before believing one.

*Generated by forgx.dev*
