# Decisions

Each decision names what the code does today, what it was weighed against, and the cost that came with it. Code references are to `src/client.js` unless noted.

## 1. Every write is two tools

Chose a `preview_*` tool that never writes plus a `record_*` tool that only accepts a token from that preview, over a single tool that posts on the first call, because the person needs to see the exact entry (customer, amount, balance after, deposit account) before anything reaches the books. The tool descriptions in `src/mcp-server.js` tell the client to show the preview and wait for a yes. Cost we accepted: two calls per write, and the server cannot force the client to actually show the preview to a person; it can only refuse writes that skip the preview.

## 2. Tokens are single use, burned before the write, and kept in memory

Chose to delete the token as soon as it is checked (before the balance re-check and before the post), with a 10 minute expiry, over keeping it alive until a write succeeds, because a token that survives a failure can be replayed and could post twice. Tokens live in an in-memory map rather than a database, which keeps the server to one process with no storage to secure. Cost we accepted: any failure after the check, including a network error, means running the preview again, and restarting the server discards every pending token.

## 3. Re-read the invoice right before posting a payment

Chose to read the invoice again at confirm time and refuse to post if the balance differs from the preview, over trusting the preview snapshot, because a competing payment can land in the minutes between preview and approval and the person approved the old numbers. Cost we accepted: one extra API read per payment, and a stale preview means starting over. Invoice creation has no matching re-check.

## 4. Policy rejections and duplicates stop at the preview

Chose to reject overpayments and already-paid invoices, and to return every match when an invoice number or customer name is not unique, before a token exists, over letting the agent pick the likeliest match or handle an overpayment as a credit, because a wrong guess becomes a wrong entry. Cost we accepted: these cases go back to a person to handle in the accounting system, and the policy is fixed in code rather than set per company.

## 5. An append-only audit line names the approver

Chose to require `approved_by` on every write and append one JSON line per posted write or failed post (`logWrite`, path set by `WRITE_LOG_PATH`), over relying only on the accounting system's own history, because every write goes through one authorized app connection, so that history cannot say which person approved. Cost we accepted: the name is whatever the client passes. It is recorded, not authenticated, and refusals before posting (expired token, changed balance) leave no line.
