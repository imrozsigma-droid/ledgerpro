# API Coverage — ledgerpro

**28 of 78 declared routes exercised — 36%.** 148 requests recorded across the suites.

Generated from the live test runs, not written by hand. Every [x] below was a real
HTTP request against a running server and a real Postgres.

| | Method | Route | Requests | Tiers |
|---|---|---|---:|---|
| [x] | `GET` | `/api/accounts` | 17 | tier1, tier5, tier5c |
| [x] | `POST` | `/api/accounts` | 13 | tier1, tier5, tier5c |
| [x] | `DELETE` | `/api/accounts/:id` | 2 | tier1 |
| [x] | `GET` | `/api/accounts/:id` | 4 | tier1, tier5 |
| [x] | `PUT` | `/api/accounts/:id` | 5 | tier1, tier5 |
| [x] | `PATCH` | `/api/accounts/:id/transition` | 2 | tier1 |
| [x] | `GET` | `/api/admin/fx/rates` | 1 | tier5 |
| [ ] | `POST` | `/api/admin/fx/rates` | — | *not covered* |
| [ ] | `POST` | `/api/approvals` | — | *not covered* |
| [ ] | `PATCH` | `/api/approvals/:id/approve` | — | *not covered* |
| [ ] | `PATCH` | `/api/approvals/:id/reject` | — | *not covered* |
| [ ] | `GET` | `/api/approvals/pending` | — | *not covered* |
| [ ] | `GET` | `/api/approvals/status/:entityType/:entityId` | — | *not covered* |
| [ ] | `GET` | `/api/currencies` | — | *not covered* |
| [x] | `GET` | `/api/customers` | 4 | tier1 |
| [x] | `POST` | `/api/customers` | 10 | tier1, tier5, tier5c |
| [x] | `DELETE` | `/api/customers/:id` | 5 | tier1, tier5, tier5c |
| [x] | `GET` | `/api/customers/:id` | 3 | tier1, tier5 |
| [x] | `PUT` | `/api/customers/:id` | 5 | tier1, tier5 |
| [ ] | `GET` | `/api/drive/files` | — | *not covered* |
| [ ] | `GET` | `/api/drive/files/:fileId/link` | — | *not covered* |
| [ ] | `POST` | `/api/drive/files/:fileId/public` | — | *not covered* |
| [ ] | `POST` | `/api/drive/files/:fileId/share` | — | *not covered* |
| [x] | `POST` | `/api/drive/receipts/:entity/:id` | 5 | tier5, tier5c |
| [ ] | `POST` | `/api/drive/upload` | — | *not covered* |
| [ ] | `GET` | `/api/expenses` | — | *not covered* |
| [x] | `POST` | `/api/expenses` | 2 | tier5, tier5c |
| [ ] | `GET` | `/api/expenses/:id` | — | *not covered* |
| [ ] | `PUT` | `/api/expenses/:id` | — | *not covered* |
| [ ] | `PATCH` | `/api/expenses/:id/transition` | — | *not covered* |
| [ ] | `GET` | `/api/export/:entity` | — | *not covered* |
| [ ] | `POST` | `/api/export/:entity/drive` | — | *not covered* |
| [ ] | `POST` | `/api/export/:entity/sheet` | — | *not covered* |
| [ ] | `POST` | `/api/fx/convert` | — | *not covered* |
| [ ] | `GET` | `/api/fx/quote` | — | *not covered* |
| [ ] | `GET` | `/api/invoices` | — | *not covered* |
| [x] | `POST` | `/api/invoices` | 8 | tier5, tier5c |
| [ ] | `DELETE` | `/api/invoices/:id` | — | *not covered* |
| [x] | `GET` | `/api/invoices/:id` | 1 | tier5 |
| [x] | `PUT` | `/api/invoices/:id` | 1 | tier5 |
| [x] | `PATCH` | `/api/invoices/:id/transition` | 2 | tier5c |
| [ ] | `GET` | `/api/ledger/balance/:account` | — | *not covered* |
| [ ] | `GET` | `/api/ledger/entries/:account` | — | *not covered* |
| [x] | `POST` | `/api/ledger/entry` | 1 | tier5 |
| [ ] | `POST` | `/api/ledger/reverse/:pairId` | — | *not covered* |
| [ ] | `GET` | `/api/payments` | — | *not covered* |
| [x] | `POST` | `/api/payments` | 14 | tier5, tier5c |
| [ ] | `GET` | `/api/payments/:id` | — | *not covered* |
| [ ] | `POST` | `/api/sheets/bulk` | — | *not covered* |
| [ ] | `POST` | `/api/sheets/rows` | — | *not covered* |
| [ ] | `GET` | `/api/transactions` | — | *not covered* |
| [x] | `POST` | `/api/transactions` | 3 | tier5 |
| [ ] | `GET` | `/api/transactions/:id` | — | *not covered* |
| [ ] | `PUT` | `/api/transactions/:id` | — | *not covered* |
| [ ] | `PATCH` | `/api/transactions/:id/transition` | — | *not covered* |
| [x] | `GET` | `/api/v1/admin/cron` | 3 | tier5c |
| [ ] | `POST` | `/api/v1/admin/cron/:name/disable` | — | *not covered* |
| [ ] | `POST` | `/api/v1/admin/cron/:name/enable` | — | *not covered* |
| [x] | `POST` | `/api/v1/admin/cron/:name/run` | 3 | tier5c |
| [x] | `GET` | `/api/v1/audit` | 1 | tier5c |
| [ ] | `GET` | `/api/v1/audit/:entityType/:entityId` | — | *not covered* |
| [ ] | `GET` | `/api/v1/audit/compliance` | — | *not covered* |
| [ ] | `GET` | `/api/v1/audit/user/:userId` | — | *not covered* |
| [ ] | `GET` | `/auth/audit` | — | *not covered* |
| [ ] | `GET` | `/auth/audit/all` | — | *not covered* |
| [x] | `POST` | `/auth/login` | 17 | tier1, tier3, tier5, tier5c |
| [x] | `POST` | `/auth/logout` | 1 | tier5 |
| [ ] | `DELETE` | `/auth/me` | — | *not covered* |
| [ ] | `GET` | `/auth/me` | — | *not covered* |
| [ ] | `POST` | `/auth/pin/disable` | — | *not covered* |
| [ ] | `POST` | `/auth/pin/login` | — | *not covered* |
| [ ] | `POST` | `/auth/pin/setup` | — | *not covered* |
| [ ] | `POST` | `/auth/refresh` | — | *not covered* |
| [x] | `POST` | `/auth/signup` | 9 | tier1, tier3, tier5, tier5c |
| [ ] | `POST` | `/auth/staff` | — | *not covered* |
| [x] | `GET` | `/health` | 2 | tier5c |
| [ ] | `GET` | `/health/detailed` | — | *not covered* |
| [ ] | `GET` | `/ready` | — | *not covered* |

## Requests matching no declared route

Expected — these are the deliberate 404 probes, path-traversal attempts and
cross-tenant lookups from the security tiers.

- `PATCH /api/customers/8fad379b-b166-41c3-82a6-90d012d17736/transition` × 1
- `POST /api/v1/audit` × 1
- `DELETE /api/v1/audit` × 1
- `PUT /api/v1/audit` × 1

*Generated by forgx.dev*
