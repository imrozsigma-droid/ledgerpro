## Project
name: ledgerpro

## Roles
- owner: owns the organization, manages members, settings and billing, full control
- admin: manage accounts, customers and invoices, approve expenses, void transactions
- accountant: create and post transactions, submit expenses, record payments, view ledgers
- viewer: read-only access to balances, ledgers and reports

## Entities

### account
Fields: name, account_type, currency, current_balance
Status: active, archived
Workflow: active → archived
Permissions:
- view:   owner, admin, accountant, viewer
- create: admin
- update: owner, admin
- delete: admin
Business Rules:
- An account belongs to the organization that created it and is never visible across organizations.
- Archived accounts are read-only and reject new transactions.
- An account's currency cannot be changed once it has any posted transaction.

### transaction
Fields: description, reference, debit_account_id, credit_account_id, amount, currency, transaction_date
Status: draft, posted, voided
Workflow: draft → posted → voided
Relationships: transaction belongs to account
Permissions:
- view:   owner, admin, accountant, viewer
- create: accountant, admin
- update: accountant, admin
Notify:
- on posted: email owner
Business Rules:
- The debit account and the credit account must be different accounts.
- The debit account, the credit account and the transaction must all use the same currency.
- The amount must be greater than zero.
- A posted transaction is immutable — it may only be voided, never edited.
- Posting a transaction updates both the debit and the credit account balances.

### customer
Fields: name, email, tax_id, billing_address
Permissions:
- view:   owner, admin, accountant, viewer
- create: accountant, admin
- update: accountant, admin
- delete: admin
Business Rules:
- A customer belongs to a single organization and is never shared across organizations.

### invoice
Fields: customer_id, invoice_number, amount, currency, issue_date, due_date, notes
Status: draft, sent, paid, overdue, void
Workflow: draft → sent → paid
Relationships: invoice belongs to customer
Permissions:
- view:   owner, admin, accountant, viewer
- create: accountant, admin
- update: accountant, admin
- delete: admin
Notify:
- on sent: email customer
Business Rules:
- Each invoice is assigned a sequential invoice number within the organization.
- An invoice amount must be greater than zero.
- An invoice is marked paid only when its recorded payments cover the full amount.

### payment
Fields: invoice_id, amount, currency, method, paid_at, reference
Relationships: payment belongs to invoice
Permissions:
- view:   owner, admin, accountant, viewer
- create: accountant, admin
Business Rules:
- A payment cannot exceed the invoice's outstanding balance.
- A payment must use the same currency as the invoice it is applied to.
- When total payments equal the invoice amount, the invoice becomes paid.

### expense
Fields: description, category, vendor, amount, currency, expense_date, receipt_key, submitted_by
Status: submitted, approved, rejected, reimbursed
Workflow: submitted → approved → reimbursed
Permissions:
- view:   owner, admin, accountant, viewer
- create: accountant, admin
- update: owner, admin
Notify:
- on approved: email owner
Business Rules:
- An expense above the organization's approval threshold must be approved by an admin before it can be reimbursed.
- An expense may only be reimbursed after it has been approved.
- Approving an expense posts a matching transaction to the ledger.
- A receipt is stored in Drive; only a shareable link is returned, never the raw file.

## Integrations
- [x] email
- [x] cron
- [x] uploads

## Services

### sheets
- use: append_row, bulk_write
- append_row: append every posted transaction to the organization's Google Sheet ledger
- bulk_write: export a full period's ledger and expense report to a spreadsheet on demand

### drive
- use: upload_file, list_files, share_file
- upload_file: upload expense receipts and generated invoice PDFs to Google Drive
- list_files: list an organization's stored receipts and documents
- share_file: share a branded statement or invoice PDF with a customer via a link

## Global Business Rules
- Every account, transaction, customer, invoice, payment and expense is scoped to a single organization (tenant) and is never visible across organizations.
- Double-entry: every posted transaction debits exactly one account and credits exactly one account for the same amount and currency, so the ledger always balances.
- Posted transactions are immutable; corrections are made by voiding and re-posting, never by editing.
- Invoice numbers are sequential per organization.
- Expenses follow an approval chain — submit, approve or reject, then reimburse — and only approved expenses post to the ledger.
- Overdue invoices are marked by a daily scheduled job when their due date has passed and they are not yet paid.
- Monetary amounts are stored in minor units with an explicit currency; cross-currency postings and reports use live exchange rates.

<!-- FORGX_TEMPLATE_V1 -->

<!-- FORGX_FEATURE_CONTRACTS_V1 -->
```json
[]
```

*Generated by forgx.dev*
