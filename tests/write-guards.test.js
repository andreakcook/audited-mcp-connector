'use strict';

// Offline tests for the guarded write flow. No network, no credentials:
// node-quickbooks and the auth module are replaced with in-memory fakes.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-')), 'writes.jsonl');
process.env.WRITE_LOG_PATH = logPath;

const books = {
  invoices: [
    { Id: '1', DocNumber: 'INV-1001', TotalAmt: 100, Balance: 100, CustomerRef: { value: 'c1', name: 'Acme Supply' } },
    { Id: '2', DocNumber: 'INV-1002', TotalAmt: 50, Balance: 0, CustomerRef: { value: 'c1', name: 'Acme Supply' } },
    { Id: '3', DocNumber: 'INV-2000', TotalAmt: 20, Balance: 20, CustomerRef: { value: 'c2', name: 'Birch Studio' } },
    { Id: '4', DocNumber: 'INV-2000', TotalAmt: 30, Balance: 30, CustomerRef: { value: 'c3', name: 'Cedar Works' } },
  ],
  payments: [],
};

function matches(record, criteria) {
  return criteria.every((c) => c.field === 'fetchAll' || String(record[c.field]) === String(c.value));
}

class FakeQuickBooks {
  findInvoices(criteria, cb) {
    cb(null, { QueryResponse: { Invoice: books.invoices.filter((i) => matches(i, criteria)) } });
  }
  findAccounts(criteria, cb) {
    cb(null, { QueryResponse: { Account: [{ Id: '35', Name: 'Undeposited Funds' }] } });
  }
  createPayment(payment, cb) {
    const created = { Id: String(books.payments.length + 1), ...payment };
    books.payments.push(created);
    const invoice = books.invoices.find((i) => i.Id === payment.Line[0].LinkedTxn[0].TxnId);
    invoice.Balance = Math.round((invoice.Balance - payment.TotalAmt) * 100) / 100;
    cb(null, created);
  }
}

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'node-quickbooks') return FakeQuickBooks;
  if (request === './auth') return { getValidToken: async () => 'fake-token', loadTokens: () => ({ realmId: 'sandbox-realm' }) };
  return originalLoad.call(this, request, parent, isMain);
};

const client = require('../src/client');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('preview does not write and returns a confirm token', async () => {
  const result = await client.previewPayment('INV-1001', 40);
  assert.strictEqual(result.status, 'ready');
  assert.match(result.confirm_token, /^[0-9a-f]{32}$/);
  assert.strictEqual(result.preview.balanceAfter, 60);
  assert.strictEqual(books.payments.length, 0);
});

test('overpayment is rejected before any token exists', async () => {
  const result = await client.previewPayment('INV-1001', 500);
  assert.strictEqual(result.status, 'overpayment_rejected');
  assert.strictEqual(result.confirm_token, undefined);
});

test('already-paid invoice is rejected', async () => {
  assert.strictEqual((await client.previewPayment('INV-1002', 10)).status, 'already_paid');
});

test('unknown invoice number returns not_found', async () => {
  assert.strictEqual((await client.previewPayment('INV-9999', 10)).status, 'not_found');
});

test('duplicate invoice numbers are surfaced, never guessed', async () => {
  const result = await client.previewPayment('INV-2000', 5);
  assert.strictEqual(result.status, 'ambiguous');
  assert.strictEqual(result.matches.length, 2);
});

test('confirm token posts once and cannot be reused', async () => {
  const { confirm_token: token } = await client.previewPayment('INV-1001', 40);
  const posted = await client.recordPayment(token, 'Jordan Lee');
  assert.strictEqual(posted.status, 'posted');
  assert.strictEqual(posted.balanceRemaining, 60);
  assert.strictEqual(books.payments.length, 1);
  await assert.rejects(() => client.recordPayment(token, 'Jordan Lee'), /Unknown confirm token/);
  assert.strictEqual(books.payments.length, 1);
});

test('unknown token is refused', async () => {
  await assert.rejects(() => client.recordPayment('0'.repeat(32), 'Jordan Lee'), /Unknown confirm token/);
});

test('balance re-check refuses a stale preview', async () => {
  const { confirm_token: token } = await client.previewPayment('INV-1001', 10);
  books.invoices[0].Balance = 55; // a competing payment lands between preview and confirm
  const result = await client.recordPayment(token, 'Jordan Lee');
  assert.strictEqual(result.status, 'balance_changed');
  assert.strictEqual(books.payments.length, 1);
});

test('token expires after ten minutes', async () => {
  books.invoices[0].Balance = 60;
  const { confirm_token: token } = await client.previewPayment('INV-1001', 10);
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000 + 1000;
  try {
    await assert.rejects(() => client.recordPayment(token, 'Jordan Lee'), /expired/);
  } finally {
    Date.now = realNow;
  }
});

test('audit log records the successful write', async () => {
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].action, 'record_payment');
  assert.strictEqual(lines[0].result, 'success');
  assert.strictEqual(lines[0].approvedBy, 'Jordan Lee');
});

test('a write without an approver is refused before posting and keeps the token', async () => {
  books.invoices[0].Balance = 60;
  const paymentsBefore = books.payments.length;
  const { confirm_token: token } = await client.previewPayment('INV-1001', 5);
  await assert.rejects(() => client.recordPayment(token, '  '), /approved_by is required/);
  await assert.rejects(() => client.recordPayment(token), /approved_by is required/);
  assert.strictEqual(books.payments.length, paymentsBefore);
  const posted = await client.recordPayment(token, 'Jordan Lee');
  assert.strictEqual(posted.status, 'posted');
});

test('an invoice without an approver is refused before posting', async () => {
  await assert.rejects(() => client.recordInvoice('0'.repeat(32), ''), /approved_by is required/);
  await assert.rejects(() => client.recordInvoice('0'.repeat(32)), /approved_by is required/);
});

(async () => {
  const log = console.log;
  console.log = () => {}; // silence connector chatter
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      log(`ok   ${name}`);
    } catch (err) {
      failed += 1;
      log(`FAIL ${name}\n     ${err.message}`);
    }
  }
  log(`\n${tests.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
