# Architecture

One MCP server process, started over stdio by an MCP client. Read tools pass straight through to the accounting API. Write tools are split in two, and a person approves between them.

```mermaid
flowchart LR
  agent["MCP client<br/>(Claude or other)"]
  person(["Person reads the preview<br/>and says yes"])

  subgraph server["MCP server: src/mcp-server.js + src/client.js"]
    reads["Read tools<br/>get_invoices, get_open_invoices,<br/>get_payment_matches, ..."]
    preview["preview_payment / preview_invoice<br/>policy checks, never writes,<br/>returns preview + token"]
    store[("Pending map in memory<br/>random token, single use,<br/>10 minute expiry")]
    record["record_payment / record_invoice<br/>needs token + approved_by,<br/>burns the token"]
    recheck{"Payment only:<br/>re-read invoice,<br/>balance unchanged?"}
    refused(["balance_changed:<br/>nothing posts"])
    audit[("Audit log, one JSON line<br/>logs/payment-writes.*.jsonl")]
  end

  api[("Accounting API<br/>tested: QuickBooks sandbox")]

  agent -->|read| reads
  agent -->|"1. preview"| preview
  preview -->|"payload under token"| store
  agent <-->|"2. show preview / 3. yes + name"| person
  agent -->|"4. token + approved_by"| record
  store -->|"token checked, then deleted"| record
  record --> recheck
  recheck -->|changed| refused
  recheck -->|"unchanged: post"| api
  record -->|"invoice: post"| api
  record -->|"posted or failed post"| audit
  reads --> api
  preview -->|"look up invoice or customer"| api
```

| Component | File | What it does |
|---|---|---|
| MCP server | `src/mcp-server.js` | Registers 12 read tools and 4 write tools over stdio, with zod input schemas. Tool descriptions tell the client to show the preview and wait for a yes. |
| Read tools | `src/client.js` | Query the accounting API. Invoice lookups return every match, because invoice numbers are not unique. |
| Preview tools | `src/client.js` (`previewPayment`, `previewInvoice`) | Resolve the record, apply policy (no overpayments, no already-paid invoices, no guessing between duplicates or similar customer names), build the exact payload, return a readable preview. Never write. |
| Pending store and token | `src/client.js` (`pendingPayments`) | In-memory map keyed by a random 32 character hex token. Single use, 10 minute expiry. Lost on restart. |
| Record tools | `src/client.js` (`recordPayment`, `recordInvoice`) | Require `approved_by` and a live token, burn the token, then post. |
| Balance re-check | `src/client.js` (`recordPayment`) | Re-reads the invoice and refuses to post if the balance moved since the preview. Payments only; invoice creation has no re-check. |
| Audit log | `src/client.js` (`logWrite`) | Appends one JSON line per posted write or failed post, with `approvedBy`. Path set by `WRITE_LOG_PATH`. Refusals before posting are not logged. |
| Person | outside the repo | Approval happens in the MCP client. The server records the name it is given; it does not verify it. |
| Auth and keys | `src/auth.js`, `src/index.js`, `tools/enter-keys.js`, `refresh-tokens.js` | One-time OAuth, token refresh, and a localhost form so keys never pass through chat. |
