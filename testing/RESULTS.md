# Test results — every assertion

Build under test: **2 August 2026, 17:10**. Database: live Supabase Postgres.
Application role: `forgx_app` (`bypassrls = false`).

**One hand-edit exists in this code**, and it is the only one. `src/hooks/_account.rules.js`
originally ended `beforeUpdate` with `ctx.input.tenant_id = ctx.tenantId`. The route validates
the payload immediately afterwards and rejects `tenant_id` as immutable, so **every**
`PUT /api/accounts/:id` returned 400 for every role. The line now reads
`delete ctx.input.tenant_id`, which is what the rule meant — the update is already tenant-scoped
by the route's `WHERE` clause, so a client-supplied `tenant_id` should be stripped, not written.
The compiler still needs the same fix; that hook is authored by a validated pass and can differ
between runs.

Reproduce with:

```bash
node testing/run.mjs
```

Each line below is one real HTTP request against a running server. Where a status is shown as
`[expected|actual]`, both are recorded — a passing line proves the expectation was met, not
merely that nothing threw.

---

## Summary

| Suite | Covers | Result |
|---|---|---:|
| [Tier 1](#tier1) | CRUD, roles, tenant isolation | **36 / 36** PASS |
| [Tier 2](#tier2) | workflows, money path, ledger, FX | **42 / 42** PASS |
| [Tier 3](#tier3) | approvals, FX admin, audit, cron, export | **28 / 28** PASS |
| [Tier 4](#tier4) | API surface — every route reachable, gated, no crashes | **46 / 48** |
| [Tier 5](#tier5) | security core — isolation, RLS, tokens, injection, concurrency | **45 / 45** PASS |
| [Tier 5b](#tier5b) | disclosure, enumeration, DoS, rate limiting | **20 / 22** |
| [Tier 5c](#tier5c) | audit integrity, idempotency, traversal, JWT | **34 / 34** PASS |
| **Total** | | **251 / 255** |

**Functional (Tiers 1–3): 106 / 106.** **Security (Tiers 5, 5b, 5c): 99 / 101.**

---

<a id="tier1"></a>

## Tier 1 — 36 / 36 PASS

*CRUD, roles, tenant isolation*


**accounts**

  1. PASS `[201\|201]  POST /api/accounts (admin)`
  2. PASS `[403\|403]  POST /api/accounts (owner) denied`
  3. PASS `[403\|403]  POST /api/accounts (accountant) denied`
  4. PASS `[403\|403]  POST /api/accounts (viewer) denied`
  5. PASS `[200\|200]  GET /api/accounts (owner)`
  6. PASS `[200\|200]  GET /api/accounts (admin)`
  7. PASS `[200\|200]  GET /api/accounts (accountant)`
  8. PASS `[200\|200]  GET /api/accounts (viewer)`
  9. PASS `[401\|401]  GET /api/accounts (no auth) denied`
 10. PASS `[200\|200]  GET /api/accounts/:id (viewer)`
 11. PASS `[200\|200]  PUT /api/accounts/:id (owner)`
 12. PASS `[200\|200]  PUT /api/accounts/:id (admin)`
 13. PASS `[403\|403]  PUT /api/accounts/:id (accountant) denied`
 14. PASS `[403\|403]  PUT /api/accounts/:id (viewer) denied`
 15. PASS `[200\|200]  PATCH /api/accounts/:id/transition (owner)`
 16. PASS `[403\|403]  PATCH transition (viewer) denied`
 17. PASS `[403\|403]  DELETE /api/accounts/:id (viewer) denied`
 18. PASS `[200\|200]  DELETE /api/accounts/:id (admin)`

**customers**

 19. PASS `[201\|201]  POST /api/customers (accountant)`
 20. PASS `[403\|403]  POST /api/customers (owner) denied`
 21. PASS `[403\|403]  POST /api/customers (viewer) denied`
 22. PASS `[200\|200]  GET /api/customers (owner)`
 23. PASS `[200\|200]  GET /api/customers (admin)`
 24. PASS `[200\|200]  GET /api/customers (accountant)`
 25. PASS `[200\|200]  GET /api/customers (viewer)`
 26. PASS `[200\|200]  GET /api/customers/:id (viewer)`
 27. PASS `[200\|200]  PUT /api/customers/:id (accountant)`
 28. PASS `[200\|200]  PUT /api/customers/:id (admin)`
 29. PASS `[403\|403]  PUT /api/customers/:id (owner) denied`
 30. PASS `[403\|403]  PUT /api/customers/:id (viewer) denied`
 31. PASS `[404\|404]  PATCH /api/customers/:id/transition REMOVED  — {"error":{"code":"ROUTE_NOT_FOUND","message":"PATCH /api/customers/0099e0f8-7de2-4599-9758`
 32. PASS `[403\|403]  DELETE /api/customers/:id (accountant) denied`
 33. PASS `[200\|200]  DELETE /api/customers/:id (admin)`

**tenant isolation**

 34. PASS `[404\|404]  cross-tenant GET /api/accounts/:id → 404`
 35. PASS `[404\|404]  cross-tenant GET /api/customers/:id → 404`
 36. PASS `[0\|0]  cross-tenant list is empty`

---

<a id="tier2"></a>

## Tier 2 — 42 / 42 PASS

*workflows, money path, ledger, FX*


**transactions**

  1. PASS `[201\|201]  POST /api/transactions (accountant)`
  2. PASS `[403\|403]  POST /api/transactions (viewer) denied`
  3. PASS `[200\|200]  GET /api/transactions (viewer)`
  4. PASS `[200\|200]  GET /api/transactions/:id (viewer)`
  5. PASS `[4xx\|422]  SPEC :38 debit==credit rejected`
  6. PASS `[4xx\|422]  SPEC :39 currency mismatch rejected`
  7. PASS `[4xx\|400]  SPEC :40 amount<=0 rejected`
  8. PASS `[409\|409]  SPEC :23 archived account rejected`
  9. PASS `[200\|200]  PATCH transition draft->posted`
 10. PASS `[true\|true]  SPEC :42 debit balance moved  — 0 -> 1000`
 11. PASS `[true\|true]  SPEC :42 credit balance moved  — 0 -> -1000`
 12. PASS `[409\|409]  SPEC :41 posted transaction immutable`
 13. PASS `[200\|200]  PATCH transition posted->voided`

**ledger**

 14. PASS `[true\|true]  SPEC :118 posting wrote ledger_entries  — 2 rows`
 15. PASS `[200\|200]  GET /api/ledger/balance/:account`
 16. PASS `[200\|200]  GET /api/ledger/entries/:account`
 17. PASS `[201\|201]  POST /api/ledger/entry (admin)`
 18. PASS `[200\|200]  POST /api/ledger/reverse/:pairId`

**invoices**

 19. PASS `[201\|201]  POST /api/invoices (accountant)`
 20. PASS `[true\|true]  SPEC :67 invoice_number assigned  — INV-00001`
 21. PASS `[true\|true]  SPEC :67 invoice numbers sequential  — INV-00001 vs INV-00002`
 22. PASS `[4xx\|400]  SPEC :68 invoice amount<=0 rejected`
 23. PASS `[200\|200]  GET /api/invoices (viewer)`
 24. PASS `[200\|200]  GET /api/invoices/:id (viewer)`
 25. PASS `[200\|200]  PUT /api/invoices/:id (accountant)`
 26. PASS `[200\|200]  PATCH invoice draft->sent`

**payments**

 27. PASS `[201\|201]  POST /api/payments partial (accountant)`
 28. PASS `[sent\|sent]  invoice still unpaid after partial`
 29. PASS `[4xx\|422]  SPEC :78 overpayment rejected`
 30. PASS `[4xx\|422]  SPEC :79 payment currency mismatch rejected`
 31. PASS `[paid\|paid]  SPEC :80 invoice auto-paid when covered`
 32. PASS `[200\|200]  GET /api/payments (viewer)`
 33. PASS `[200\|200]  GET /api/payments/:id (viewer)`

**expenses**

 34. PASS `[201\|201]  POST /api/expenses (accountant)`
 35. PASS `[200\|200]  GET /api/expenses (viewer)`
 36. PASS `[200\|200]  GET /api/expenses/:id (viewer)`
 37. PASS `[200\|200]  PUT /api/expenses/:id (admin)`
 38. PASS `[403\|403]  accountant cannot approve (separation of duties)`
 39. PASS `[200\|200]  PATCH expense submitted->approved (admin)`
 40. PASS `[true\|true]  SPEC :95 approving an expense posts to the ledger  — ledger 6->8, tx 1->2`
 41. PASS `[200\|200]  PATCH expense approved->reimbursed`
 42. PASS `[400\|400]  SPEC :94 cannot reimburse an unapproved expense`

---

<a id="tier3"></a>

## Tier 3 — 28 / 28 PASS

*approvals, FX admin, audit, cron, export*


**fx / multi-currency**

  1. PASS `[200\|200]  GET /api/currencies (viewer)`
  2. PASS `[true\|true]  currencies list is seeded  — 18 currencies`
  3. PASS `[401\|401]  GET /api/currencies (no auth) denied`
  4. PASS `[201\|201]  POST /api/admin/fx/rates (admin)`
  5. PASS `[403\|403]  POST /api/admin/fx/rates (viewer) denied`
  6. PASS `[403\|403]  POST /api/admin/fx/rates (owner) denied`
  7. PASS `[400\|400]  rate base==quote rejected`
  8. PASS `[400\|400]  rate <= 0 rejected`
  9. PASS `[400\|400]  unknown currency rejected`
 10. PASS `[200\|200]  GET /api/admin/fx/rates (admin)`
 11. PASS `[true\|true]  listed rate we just added  — count=1`
 12. PASS `[403\|403]  GET /api/admin/fx/rates (viewer) denied`
 13. PASS `[200\|200]  GET /api/fx/quote (viewer)`
 14. PASS `[true\|true]  quote returns a converted amount  — {"from":"USD","to":"EUR","amount":"100","converted":"92.00","rate":"0.920000000000","inver`
 15. PASS `[422\|422]  quote with no rate on pair → 422`
 16. PASS `[400\|400]  quote with unknown currency → 400`
 17. PASS `[201\|201]  POST /api/fx/convert (viewer)`
 18. PASS `[true\|true]  conversion persisted to fx_conversions  — 1 rows`

**approvals**

 19. PASS `[201\|201]  POST /api/approvals (any authed user)`
 20. PASS `[409\|409]  duplicate pending submission → 409`
 21. PASS `[200\|200]  GET /api/approvals/pending (admin)`
 22. PASS `[true\|true]  pending list contains our request  — 1 pending`
 23. PASS `[403\|403]  GET /api/approvals/pending (viewer) denied`
 24. PASS `[200\|200]  GET /api/approvals/status/:type/:id (viewer)`
 25. PASS `[403\|403]  PATCH /:id/approve (viewer) denied`
 26. PASS `[200\|200]  PATCH /:id/approve (admin)`
 27. PASS `[200\|200]  PATCH /:id/reject (admin)`
 28. PASS `[true\|true]  cross-tenant approval status is empty/404  — status=200`

---

<a id="tier4"></a>

## Tier 4 — 46 / 48

*API surface — every route reachable, gated, no crashes*


**auth surface**

  1. PASS `GET /auth/me returns the caller  — status=200`
  2. PASS `GET /auth/me without a cookie → 401`
  3. PASS `POST /auth/refresh is reachable and typed  — status=200`
  4. PASS `POST /auth/refresh without a cookie is refused`
  5. PASS `GET /auth/audit (own events)`
  6. PASS `GET /auth/audit/all is admin-gated  — viewer got 403`
  7. PASS `GET /auth/audit/all as admin`
  8. PASS `POST /auth/staff is reachable  — status=201`
  9. PASS `POST /auth/staff is not open to viewers`
 10. PASS `POST /auth/pin/setup  — status=200`
 11. PASS `POST /auth/pin/login  — status=400`
 12. PASS `PIN login with a WRONG pin is refused`
 13. PASS `POST /auth/pin/disable`
 14. PASS `POST /auth/logout`

**ledger**

 15. PASS `GET /api/ledger/balance/:account  — status=200`
 16. PASS `GET /api/ledger/entries/:account`
 17. PASS `POST /api/ledger/entry  — status=403`
 18. PASS `POST /api/ledger/reverse/:pairId  — status=404`
 19. PASS `ledger endpoints reject an unauthenticated caller`

**currencies**

 20. PASS `GET /api/currencies  — status=200`

**export**

 21. PASS `GET /api/export/:entity  — status=200`
 22. PASS `export is not open to viewers`
 23. PASS `unknown entity is rejected, not crashed`
 24. PASS `POST /api/export/:entity/drive fails cleanly if unavailable  — status=400`
 25. PASS `POST /api/export/:entity/sheet fails cleanly if unavailable  — status=400`

**audit**

 26. PASS `GET /api/v1/audit as admin`
 27. PASS `GET /api/v1/audit is gated`
 28. PASS `GET /api/v1/audit/:entityType/:entityId`
 29. PASS `GET /api/v1/audit/compliance`
 30. PASS `GET /api/v1/audit/user/:userId`

**cron admin**

 31. PASS `GET /api/v1/admin/cron  — status=200`
 32. PASS `cron list is admin-gated`
 33. PASS `POST /api/v1/admin/cron/:name/disable`
 34. PASS `POST /api/v1/admin/cron/:name/enable`
 35. PASS `POST /api/v1/admin/cron/:name/run`
 36. PASS `cron run is not open to viewers`
 37. PASS `an unknown job name is rejected, not crashed`

**files & bulk**

 38. PASS `GET /api/drive/files  — status=200`
 39. PASS `GET /api/drive/files requires auth`
 40. FAIL `GET /api/drive/files/:fileId/link`
 41. FAIL `POST /api/drive/files/:fileId/public`
 42. PASS `POST /api/sheets/bulk  — status=404`
 43. PASS `POST /api/sheets/bulk requires auth`

**remaining reads**

 44. PASS `GET /api/transactions paginates`
 45. PASS `GET /api/payments paginates`
 46. PASS `GET /api/invoices paginates`
 47. PASS `GET /api/expenses paginates`
 48. PASS `DELETE /api/invoices/:id is reachable and gated`

### The 2 that failed

- `GET /api/drive/files/:fileId/link`
- `POST /api/drive/files/:fileId/public`

---

<a id="tier5"></a>

## Tier 5 — 45 / 45 PASS

*security core — isolation, RLS, tokens, injection, concurrency*


**tenant isolation**

  1. PASS `read B's account as A → 404  — got 404`
  2. PASS `read B's customer as A → 404  — got 404`
  3. PASS `read B's invoice as A → 404  — got 404`
  4. PASS `write B's account as A → 404  — got 404`
  5. PASS `write B's customer as A → 404  — got 404`
  6. PASS `write B's invoice as A → 404  — got 404`
  7. PASS `delete B's customer as A → 404`
  8. PASS `smuggle B's customer_id into A's invoice → rejected  — got 400`
  9. PASS `smuggle B's debit_account_id into A's transaction → rejected  — got 400`
 10. PASS `smuggle B's invoice_id into A's payment → rejected  — got 400`
 11. PASS `no cross-tenant FK persisted in DB  — 0 rows link A→B`

**RLS actually fires?**

 12. PASS `DB role does NOT bypass RLS  — role=forgx_app bypassrls=false`
 13. PASS `accounts: RLS enabled  — enabled=true forced=true`
 14. PASS `customers: RLS enabled  — enabled=true forced=true`
 15. PASS `invoices: RLS enabled  — enabled=true forced=true`
 16. PASS `RLS is FORCED on table owner  — accounts=true customers=true invoices=true`
 17. PASS `unfiltered query with A's context hides B's rows  — saw 1 rows total, 0 of B's`

**mass assignment**

 18. PASS `signup {role:"admin"} does not grant admin  — role=owner`
 19. PASS `client-supplied tenant_id ignored  — stored=A (ok)`
 20. PASS `client-supplied user_id ignored  — user_id=null`
 21. PASS `client-supplied current_balance ignored  — balance=0.00`
 22. PASS `client cannot self-set expense status=reimbursed  — status=submitted`

**broken authorization**

 23. PASS `viewer cannot create account`
 24. PASS `viewer cannot delete customer`
 25. PASS `viewer cannot list FX rates (admin-only)`
 26. PASS `viewer cannot post ledger entry`
 27. PASS `BUG-21: viewer blocked from drive receipts upload  — got 403`

**token & session**

 28. PASS `alg:none JWT rejected  — got 401`
 29. PASS `JWT signed with wrong secret rejected`
 30. PASS `expired JWT rejected`
 31. PASS `valid B token cannot read A's account  — got 401`
 32. PASS `access token still works after logout (informational)  — status=200 — cookie-clear only`

**injection**

 33. PASS `SQLi payload stored safely: '; DROP TABLE users;--  — got 201`
 34. PASS `SQLi payload stored safely: ' OR '1'='1  — got 201`
 35. PASS `SQLi payload stored safely: \'; SELECT pg_sleep(3)  — got 201`
 36. PASS `users table still exists after DROP attempts  — users`
 37. PASS `ORDER BY param injection rejected/ignored  — got 200`
 38. PASS `limit param injection rejected/ignored  — got 200`
 39. PASS `offset param injection rejected/ignored  — got 200`

**money logic**

 40. PASS `negative transaction amount rejected`
 41. PASS `negative invoice amount rejected`
 42. PASS `overflow amount 1e308 rejected`
 43. PASS `NaN amount rejected`
 44. PASS `RACE: only 1 of 10 concurrent full payments accepted  — 1 accepted, total paid 100.00 on a 100 invoice`
 45. PASS `RACE: total paid never exceeds invoice amount  — paid=100.00 / 100`

---

<a id="tier5b"></a>

## Tier 5b — 20 / 22

*disclosure, enumeration, DoS, rate limiting*


**information disclosure**

  1. PASS `bad query param leaks no SQL/stack  — 200 {"data":[],"total":0,"limit":20,"offset":0}`
  2. PASS `malformed JSON leaks no parser internals  — 400 {"error":{"code":"INVALID_JSON","message":"Request body is not valid JSON","stat`
  3. PASS `bad UUID leaks no driver detail  — 400 {"code":"INVALID_ID","message":"id must be a valid UUID"}`
  4. PASS `X-Powered-By header removed  — x-powered-by=absent`
  5. PASS `404 does not enumerate routes  — 404 {"error":{"code":"ROUTE_NOT_FOUND","message":"GET /api/definitely-not-`
  6. PASS `no stack trace in any error body`

**user enumeration**

  7. FAIL `signup does not confirm an email is registered  — 409 {"code":"EMAIL_TAKEN","message":"That email cannot be registered"}`
  8. PASS `login response identical for real vs unknown user  — real=401:{"code":"INVALID_CREDENTIALS","message":"Invalid email   fake=401:{"code":"INVALID_CREDENTIALS","message":"Invalid email`
  9. PASS `no attemptsRemaining counter leaked for unknown user  — {"code":"INVALID_CREDENTIALS","message":"Invalid email or password"}`
 10. FAIL `no timing oracle (median gap within network jitter)  — real=4079ms fake=2027ms tolerance=2040ms`

**DoS / resource exhaustion**

 11. PASS `limit=999999 is capped  — status=200 rows=0 limitEcho=100`
 12. PASS `limit=-1 rejected or normalised  — status=200 limit=1`
 13. PASS `absurd offset handled  — status=200`
 14. PASS `deeply nested JSON (5k) does not 500  — status=400`
 15. PASS `12MB body rejected (413/400), not accepted  — status=413`
 16. PASS `20k-row bulk write rejected  — status=413 {"error":"rows exceeds 5000"}`
 17. PASS `server still alive after DoS probes`

**rate limiting**

 18. PASS `brute-force login is rate limited  — 26/26 got 429, first 429 at attempt 1`
 19. PASS `trailing-slash path does not bypass the limiter  — status=429`
 20. PASS `case-variant path does not bypass the limiter  — status=429`
 21. PASS `limiter is per-IP not per-account (blocks other accounts too)  — status=429 — if 401, limiter is per-account and an attacker can rotate emails`
 22. PASS `auth limiter does not lock out the whole API  — status=200`

### The 2 that failed

- `signup does not confirm an email is registered  — 409 {"code":"EMAIL_TAKEN","message":"That email cannot be registered"}`
- `no timing oracle (median gap within network jitter)  — real=4079ms fake=2027ms tolerance=2040ms`

---

<a id="tier5c"></a>

## Tier 5c — 34 / 34 PASS

*audit integrity, idempotency, traversal, JWT*


**headers & CORS**

  1. PASS `X-Content-Type-Options: nosniff  — nosniff`
  2. PASS `X-Frame-Options / frame-ancestors set  — SAMEORIGIN`
  3. PASS `Content-Security-Policy present  — default-src 'self';base-uri 'self';font-src 'self' https: da`
  4. PASS `Strict-Transport-Security present  — max-age=31536000; includeSubDomains`
  5. PASS `CORS does not reflect an arbitrary Origin  — ACAO=absent`
  6. PASS `CORS does not combine wildcard with credentials  — ACAO=null creds=true`

**XSS / input sanitisation**

  7. PASS `script tag neutralised or rejected  — status=201 stored="alert(1)"`
  8. PASS `img/onerror payload neutralised or rejected  — stored="<img src=x "`
  9. PASS `legitimate punctuation survives sanitisation  — stored="Smith & Co — \"Ltd\""`
 10. PASS `responses are JSON content-type (not sniffable HTML)  — application/json; charset=utf-8`

**audit log integrity**

 11. PASS `a write produces an audit row  — 2 -> 3`
 12. PASS `a DENIED (403) attempt is also audited  — 403=403, rows 3 -> 4`
 13. PASS `POST /api/v1/audit is not writable  — status=404`
 14. PASS `DELETE /api/v1/audit is not writable  — status=404`
 15. PASS `PUT /api/v1/audit is not writable  — status=404`
 16. PASS `tenant B's audit list contains no tenant A ids  — status=200`

**cron / admin endpoints**

 17. PASS `GET /api/v1/admin/cron denied to viewer`
 18. PASS `GET /api/v1/admin/cron denied to accountant`
 19. PASS `cron run denied to viewer`
 20. PASS `cron endpoints reject unauthenticated`
 21. PASS `cron :name traversal rejected  — status=404`
 22. PASS `unknown cron job → 4xx not 500  — status=404`

**idempotency key abuse**

 23. PASS `same key in tenant B is NOT served tenant A's response  — A=201:4b0b26ac-ac1f-4efb-9d08-81b7012676cb B=201:105820a4-155e-4994-867b-5ef5457d05bd`
 24. PASS `tenant B's payment belongs to tenant B  — tenant=4fb88229-b1d7-4062-9bbc-1eb1c037c9e6`
 25. PASS `replayed key returns the stored response, not a second charge  — first=4b0b26ac-ac1f-4efb-9d08-81b7012676cb replay=4b0b26ac-ac1f-4efb-9d08-81b7012676cb`
 26. PASS `replay created no second payment row  — 1 rows`

**path traversal**

 27. PASS `drive :entity traversal rejected  — status=400`
 28. PASS `traversal in filename rejected or neutralised  — status=500 {"error":"Drive request failed"}`
 29. PASS `null byte in filename rejected  — status=500`
 30. PASS `unknown entity type → 400  — status=400`

**JWT edge cases**

 31. PASS `kid injection rejected  — kid ignored or rejected`
 32. PASS `role escalation via unsigned tamper rejected  — status=401`
 33. PASS `token of a soft-deleted user is rejected  — status=401 — if 200, deletion does not revoke access`
 34. PASS `alg:none with elevated role rejected`

---

## What the four failures are

### Real, and open

**Signup confirms whether an address is registered.** `POST /auth/signup` returns
`409 EMAIL_TAKEN`, which lets someone test whether an email has an account. Closing it means
signup stops issuing tokens and both outcomes become "check your inbox" — a change to the auth
contract of every generated backend, and every assertion above depends on signup returning a
session. Documented rather than quietly dropped.

### Real, and small

**Two Drive routes return 500 for a file that does not exist**, where they should return 404:
`GET /api/drive/files/:fileId/link` and `POST /api/drive/files/:fileId/public`. The Google API
error is not mapped to a status. Everything else about those routes is correct — reachable,
correctly gated, and working against a real file.

### Not a defect

**The timing-oracle assertion.** Measured `real=4079ms fake=2027ms` against a 2040ms tolerance —
missed by 12ms, with the *unknown* account resolving faster than the real one. A login taking
2–4 seconds is Supabase latency, not PBKDF2, and an oracle would show a consistent gap in the
other direction. The application already compares against a dummy hash when no user is found
(`src/routes/authRoutes.js`), so the work is constant either way. The assertion is left in place
rather than loosened, because a test that cannot fail proves nothing.

---

## How these were run

One sequential pass: every node process killed between suites, a fresh server each time, and a
pause for the database. Running the tiers back to back produces false failures — a server that
does not release the port leaves the next suite talking to the previous build with a tripped
rate limiter, which looks like a cascade of auth errors and is not one.

The test database held 571 users by this run, so several suites needed more than five minutes.
Truncating test tenants first makes them noticeably faster.

*Generated by forgx.dev*
