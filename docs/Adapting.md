# Adapting the pattern

## The write shape

Each write is `preview_<thing>` and `record_<thing>`.

Preview:
1. Resolve the record. No match returns `not_found`. More than one match returns `ambiguous` with all of them, and stops.
2. Apply policy. Every rejection happens here, before a token exists.
3. Build the exact payload that would post.
4. Store it in an in-memory map under a random 32 character hex token with a creation time.
5. Return `ready`, the token, and a preview the person approving it can read. Nothing is written.

Record:
1. Unknown token is an error. A token older than 10 minutes is deleted and is an error.
2. Delete the token now, so it is single use even when the write fails.
3. Re-read the live record. If the state the preview relied on moved, return `balance_changed` and do not post. (In this repo, payments do this; invoice creation does not yet.)
4. Post. Append the outcome, success or error, to the audit log.

Tool descriptions in `src/mcp-server.js` tell the assistant to show the preview and wait for a clear yes. Keep that wording when adding tools.

## Adding a tool (example: vendor bills)

1. Add a vendor lookup that mirrors `findCustomerByName` and returns every match.
2. Write `previewBill` following the shape above. Treat an ambiguous vendor or account as a stop. Treat a bill with the same vendor, amount and date or number as a duplicate to surface.
3. Write `recordBill` with the token checks, the burn, a re-check that no identical bill appeared, the create call, and the audit entry.
4. Register both in `mcp-server.js` with zod schemas.
5. Add offline tests for the happy path, ambiguity, token reuse, expiry and duplicates (see `tests/write-guards.test.js`).

## Testing stages

1. Read tools against a sandbox company.
2. The full write cycle in the sandbox, including every rejection branch.
3. Before any production use, one minimal controlled write that a person verifies in the accounting system and then reverses.

## Quirks found along the way

- Queries cap at 1,000 records. Pass `fetchAll` for any sweep that must be complete.
- The token refresh response omits the company id. `auth.js` preserves it.
- Tokens saved without a creation time never look expired. `saveTokens` stamps one.
- `node-quickbooks` direct get and delete calls can fail with a gzip header error. Queries and creates work. For deletes, call the REST endpoint directly with `Accept-Encoding: identity`.
- Sandbox companies can reject `Active = 'true'` filters with HTTP 400 and can be created empty.
- The transaction report nests sub-accounts and column order varies. Detect columns by name.
- Invoice numbers are not unique, so lookups return arrays.
- Refresh tokens expire after roughly 100 days of inactivity.
- Long-running MCP processes hold the token in memory. Restart after a token file is rotated.
