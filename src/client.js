'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || undefined });
const QuickBooks = require('node-quickbooks');
const { getValidToken, loadTokens } = require('./auth');

function safeErrorDetail(err) {
  return err?.Fault?.Error?.[0]?.Detail || err?.message || null;
}

async function getQBOClient() {
  const token = await getValidToken();
  const saved = loadTokens();
  const companyId = (saved && saved.realmId) || process.env.QBO_COMPANY_ID;
  return new QuickBooks(
    process.env.QBO_CLIENT_ID,
    process.env.QBO_CLIENT_SECRET,
    token,
    false, // no OAuth1 token secret
    companyId,
    process.env.QBO_ENVIRONMENT === 'sandbox',
    false, // debug
    null,  // minor version
    '2.0', // OAuth version
    null   // refresh token (handled by auth.js)
  );
}

function promisify(qbo, method, ...args) {
  return new Promise((resolve, reject) => {
    qbo[method](...args, (err, data) => {
      if (err) {
        const detail = safeErrorDetail(err);
        console.error(`QBO ${method} error:`, detail || `HTTP ${err?.statusCode || err?.status || 'unknown'}`);
        reject(new Error(detail || 'QBO API error'));
      } else {
        resolve(data);
      }
    });
  });
}

async function getCompanyInfo() {
  const qbo = await getQBOClient();
  const result = await promisify(qbo, 'findCompanyInfos', [{ field: 'Id', value: '1', operator: '=' }]);
  console.error('getCompanyInfo: returned 1 record');
  return result?.QueryResponse?.CompanyInfo?.[0] || null;
}

// fetchAll pages past QBO's 1,000-record query cap (node-quickbooks handles the paging).
async function queryEntity(entityType, query, fetchAll = false) {
  const qbo = await getQBOClient();
  const method = `find${entityType}s`;
  const criteria = fetchAll ? [...query, { field: 'fetchAll', value: true }] : query;
  const result = await promisify(qbo, method, criteria);
  const records = result?.QueryResponse?.[entityType] || [];
  console.error(`queryEntity(${entityType}): returned ${records.length} records${fetchAll ? ' (fetchAll)' : ''}`);
  return records;
}

async function getCustomers(activeOnly = true) {
  const query = activeOnly ? [{ field: 'Active', value: 'true', operator: '=' }] : [];
  const records = await queryEntity('Customer', query);
  console.error(`getCustomers: returned ${records.length} records`);
  return records;
}

async function getVendors(activeOnly = true) {
  const query = activeOnly ? [{ field: 'Active', value: 'true', operator: '=' }] : [];
  const records = await queryEntity('Vendor', query);
  console.error(`getVendors: returned ${records.length} records`);
  return records;
}

async function getInvoices(since = null) {
  const query = since ? [{ field: 'TxnDate', value: since, operator: '>=' }] : [];
  const records = await queryEntity('Invoice', query);
  console.error(`getInvoices: returned ${records.length} records`);
  return records;
}

async function getBills(since = null) {
  const query = since ? [{ field: 'TxnDate', value: since, operator: '>=' }] : [];
  const records = await queryEntity('Bill', query);
  console.error(`getBills: returned ${records.length} records`);
  return records;
}

async function getAccounts() {
  const records = await queryEntity('Account', []);
  console.error(`getAccounts: returned ${records.length} records`);
  return records;
}

async function getPayments(since = null) {
  const query = since ? [{ field: 'TxnDate', value: since, operator: '>=' }] : [];
  const records = await queryEntity('Payment', query);
  console.error(`getPayments: returned ${records.length} records`);
  return records;
}

// Look up invoices by the human-facing invoice number (DocNumber). Returns an array --
// QBO does not enforce DocNumber uniqueness, so callers must handle multiple matches.
async function getInvoiceByNumber(docNumber) {
  const records = await queryEntity('Invoice', [{ field: 'DocNumber', value: String(docNumber), operator: '=' }]);
  console.error(`getInvoiceByNumber(${docNumber}): returned ${records.length} records`);
  return records;
}

function agingBucket(dueDate, asOf) {
  if (!dueDate) return 'no-due-date';
  const days = Math.floor((asOf - new Date(dueDate)) / 86400000);
  if (days <= 0) return 'current';
  if (days <= 30) return '1-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
}

// All invoices with an open balance, summarized with aging buckets.
async function getOpenInvoices() {
  const records = await queryEntity('Invoice', [{ field: 'Balance', value: '0', operator: '>' }]);
  const asOf = new Date();
  const invoices = records.map((inv) => ({
    Id: inv.Id,
    DocNumber: inv.DocNumber,
    Customer: inv.CustomerRef?.name || inv.CustomerRef?.value,
    TxnDate: inv.TxnDate,
    DueDate: inv.DueDate,
    TotalAmt: inv.TotalAmt,
    Balance: inv.Balance,
    PartiallyPaid: inv.Balance < inv.TotalAmt,
    Aging: agingBucket(inv.DueDate, asOf),
  }));
  const totals = {};
  for (const inv of invoices) {
    totals[inv.Aging] = Math.round(((totals[inv.Aging] || 0) + inv.Balance) * 100) / 100;
  }
  console.error(`getOpenInvoices: returned ${invoices.length} open invoices`);
  return { asOf: asOf.toISOString().slice(0, 10), count: invoices.length, totalsByAging: totals, invoices };
}

// Payments received that are not fully applied to any transaction (UnappliedAmt > 0).
async function getUnappliedPayments() {
  const records = await queryEntity('Payment', [], true);
  const unapplied = records
    .filter((p) => (p.UnappliedAmt || 0) > 0)
    .map((p) => ({
      Id: p.Id,
      TxnDate: p.TxnDate,
      Customer: p.CustomerRef?.name || p.CustomerRef?.value,
      TotalAmt: p.TotalAmt,
      UnappliedAmt: p.UnappliedAmt,
    }));
  console.error(`getUnappliedPayments: ${unapplied.length} of ${records.length} payments have unapplied amounts`);
  return unapplied;
}

// For a date range: which payments applied to which invoices (via LinkedTxn), plus
// orphans on both sides -- unapplied payments and open invoices with no payment linked.
async function getPaymentMatches(startDate, endDate) {
  const query = [];
  if (startDate) query.push({ field: 'TxnDate', value: startDate, operator: '>=' });
  if (endDate) query.push({ field: 'TxnDate', value: endDate, operator: '<=' });
  const payments = await queryEntity('Payment', query);

  // Collect every invoice Id referenced by a payment line so we can resolve DocNumbers.
  const invoiceIds = new Set();
  for (const p of payments) {
    for (const line of p.Line || []) {
      for (const lt of line.LinkedTxn || []) {
        if (lt.TxnType === 'Invoice') invoiceIds.add(lt.TxnId);
      }
    }
  }
  const invoiceById = {};
  if (invoiceIds.size > 0) {
    const invoices = await queryEntity('Invoice', [{ field: 'Id', value: [...invoiceIds], operator: 'IN' }]);
    for (const inv of invoices) invoiceById[inv.Id] = inv;
  }

  const matches = payments.map((p) => ({
    PaymentId: p.Id,
    TxnDate: p.TxnDate,
    Customer: p.CustomerRef?.name || p.CustomerRef?.value,
    TotalAmt: p.TotalAmt,
    UnappliedAmt: p.UnappliedAmt || 0,
    AppliedTo: (p.Line || []).flatMap((line) =>
      (line.LinkedTxn || [])
        .filter((lt) => lt.TxnType === 'Invoice')
        .map((lt) => ({
          InvoiceId: lt.TxnId,
          DocNumber: invoiceById[lt.TxnId]?.DocNumber || null,
          AmountApplied: line.Amount,
          InvoiceBalance: invoiceById[lt.TxnId]?.Balance,
        }))
    ),
  }));

  const open = await getOpenInvoices();
  console.error(`getPaymentMatches: ${matches.length} payments, ${open.count} open invoices in view`);
  return {
    payments: matches,
    unappliedPayments: matches.filter((m) => m.UnappliedAmt > 0),
    openInvoices: open.invoices,
  };
}

// ---------------------------------------------------------------------------
// Payment write layer. Policy (configurable defaults): deposit to
// Undeposited Funds, partial payments allowed, overpayments rejected, and every
// write requires a preview-issued confirm token so nothing posts sight-unseen.
// ---------------------------------------------------------------------------

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const pendingPayments = new Map();
const CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;

const WRITE_LOG_PATH = process.env.WRITE_LOG_PATH
  || path.join(__dirname, '..', 'logs', `payment-writes.${process.env.MCP_SERVER_NAME || 'qbo-mcp'}.jsonl`);

// The person who saw the preview and said yes. Asserted by the calling agent, not
// authenticated here: it names the approver on each audit row, it does not prove identity.
function requireApprover(approvedBy) {
  const name = typeof approvedBy === 'string' ? approvedBy.trim() : '';
  if (!name) throw new Error('approved_by is required: name the person who approved the preview.');
  return name;
}

function logWrite(entry) {
  fs.mkdirSync(path.dirname(WRITE_LOG_PATH), { recursive: true });
  fs.appendFileSync(WRITE_LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

async function getUndepositedFundsAccount() {
  const records = await queryEntity('Account', [{ field: 'AccountSubType', value: 'UndepositedFunds', operator: '=' }]);
  if (records.length === 0) throw new Error('No Undeposited Funds account found in the chart of accounts.');
  return records[0];
}

// Step 1 of 2: validate the request and return a preview + confirm token.
// Never writes. All policy rejections happen here, before a token exists.
async function previewPayment(invoiceNumber, amount, txnDate = null) {
  if (!(amount > 0)) throw new Error('Payment amount must be greater than zero.');

  const matches = await getInvoiceByNumber(invoiceNumber);
  if (matches.length === 0) {
    return { status: 'not_found', message: `No invoice found with number ${invoiceNumber}.` };
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      message: `${matches.length} invoices share number ${invoiceNumber} - not guessing. Resolve manually.`,
      matches: matches.map((i) => ({ Id: i.Id, DocNumber: i.DocNumber, Customer: i.CustomerRef?.name, TxnDate: i.TxnDate, TotalAmt: i.TotalAmt, Balance: i.Balance })),
    };
  }

  const inv = matches[0];
  if (!(inv.Balance > 0)) {
    return { status: 'already_paid', message: `Invoice ${invoiceNumber} (${inv.CustomerRef?.name}) has a zero balance - nothing to apply.` };
  }
  if (amount > inv.Balance) {
    return {
      status: 'overpayment_rejected',
      message: `Payment $${amount} exceeds the open balance $${inv.Balance} on invoice ${invoiceNumber}. Policy: overpayments are rejected - handle manually in QBO.`,
    };
  }

  const depositAccount = await getUndepositedFundsAccount();
  const token = crypto.randomBytes(16).toString('hex');
  pendingPayments.set(token, {
    invoiceId: inv.Id,
    invoiceNumber: inv.DocNumber,
    customerId: inv.CustomerRef?.value,
    customerName: inv.CustomerRef?.name,
    amount,
    balanceAtPreview: inv.Balance,
    txnDate: txnDate || new Date().toISOString().slice(0, 10),
    depositAccountId: depositAccount.Id,
    depositAccountName: depositAccount.Name,
    createdAt: Date.now(),
  });

  return {
    status: 'ready',
    confirm_token: token,
    preview: {
      invoice: inv.DocNumber,
      customer: inv.CustomerRef?.name,
      invoiceTotal: inv.TotalAmt,
      openBalance: inv.Balance,
      applying: amount,
      balanceAfter: Math.round((inv.Balance - amount) * 100) / 100,
      partial: amount < inv.Balance,
      depositTo: depositAccount.Name,
      paymentDate: txnDate || new Date().toISOString().slice(0, 10),
    },
    message: 'Preview only - nothing has been posted. Pass confirm_token to record_payment to post this.',
  };
}

// ---------------------------------------------------------------------------
// Invoice creation. Same two-step preview/confirm pattern as payments.
// Defaults (configurable defaults): auto-increment the YYYY-NNNN doc
// number sequence, repeat the customer's last invoice structure, inherit their
// terms, post only (never auto-send; sending happens from QBO).
// ---------------------------------------------------------------------------

async function findCustomerByName(name) {
  const all = await queryEntity('Customer', [], true);
  const needle = name.toLowerCase();
  return all.filter((c) => (c.DisplayName || '').toLowerCase().includes(needle));
}

// Next invoice number in the books' YYYY-NNNN sequence. Returns null when the
// books don't use that pattern (QBO then auto-assigns).
async function nextInvoiceNumber() {
  const invoices = await queryEntity('Invoice', [], true);
  let maxSeq = 0;
  for (const inv of invoices) {
    const m = /^(\d{4})-(\d+)$/.exec(inv.DocNumber || '');
    if (m) maxSeq = Math.max(maxSeq, parseInt(m[2], 10));
  }
  if (maxSeq === 0) return null;
  return `${new Date().getFullYear()}-${maxSeq + 1}`;
}

// Step 1 of 2: build the invoice from the customer's most recent invoice and
// return a preview + confirm token. Never writes.
async function previewInvoice(customerName, amount = null, memo = null, txnDate = null) {
  const matches = await findCustomerByName(customerName);
  if (matches.length === 0) {
    return { status: 'not_found', message: `No customer found matching "${customerName}".` };
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      message: `${matches.length} customers match "${customerName}" - not guessing.`,
      matches: matches.map((c) => ({ Id: c.Id, DisplayName: c.DisplayName })),
    };
  }
  const customer = matches[0];

  const history = await queryEntity('Invoice', [{ field: 'CustomerRef', value: customer.Id, operator: '=' }]);
  if (history.length === 0) {
    return {
      status: 'no_history',
      message: `${customer.DisplayName} has no prior invoices to repeat. Create the first one in QBO, then this tool can repeat it.`,
    };
  }
  history.sort((a, b) => (a.TxnDate < b.TxnDate ? 1 : -1));
  const last = history[0];

  const itemLines = (last.Line || []).filter((l) => l.DetailType === 'SalesItemLineDetail');
  if (itemLines.length === 0) {
    return { status: 'unsupported', message: `Last invoice ${last.DocNumber} has no standard product/service lines - handle in QBO.` };
  }
  if (amount !== null && itemLines.length > 1) {
    return {
      status: 'unsupported',
      message: `Last invoice ${last.DocNumber} has ${itemLines.length} lines - an amount override is ambiguous. Omit the amount to repeat it exactly, or build the invoice in QBO.`,
    };
  }

  const lines = itemLines.map((l) => ({
    Amount: amount !== null ? amount : l.Amount,
    DetailType: 'SalesItemLineDetail',
    Description: memo !== null ? memo : l.Description,
    SalesItemLineDetail: {
      ItemRef: l.SalesItemLineDetail.ItemRef,
      ...(l.SalesItemLineDetail.Qty !== undefined && amount === null ? { Qty: l.SalesItemLineDetail.Qty } : {}),
      ...(l.SalesItemLineDetail.UnitPrice !== undefined && amount === null ? { UnitPrice: l.SalesItemLineDetail.UnitPrice } : {}),
    },
  }));
  const total = lines.reduce((s, l) => s + l.Amount, 0);
  const docNumber = await nextInvoiceNumber();

  const token = crypto.randomBytes(16).toString('hex');
  pendingPayments.set(token, {
    kind: 'invoice',
    customerId: customer.Id,
    customerName: customer.DisplayName,
    lines,
    total,
    docNumber,
    salesTermRef: last.SalesTermRef || null,
    txnDate: txnDate || new Date().toISOString().slice(0, 10),
    basedOn: last.DocNumber,
    createdAt: Date.now(),
  });

  return {
    status: 'ready',
    confirm_token: token,
    preview: {
      customer: customer.DisplayName,
      invoiceNumber: docNumber || '(QBO will auto-assign)',
      total,
      lines: lines.map((l) => ({ description: l.Description, amount: l.Amount, item: l.SalesItemLineDetail.ItemRef.name })),
      date: txnDate || new Date().toISOString().slice(0, 10),
      terms: last.SalesTermRef?.name || 'inherited from last invoice',
      basedOn: `last invoice ${last.DocNumber} (${last.TxnDate}, $${last.TotalAmt})`,
      willBeSent: false,
    },
    message: 'Preview only - nothing has been created. Pass confirm_token to record_invoice to create it. The invoice is NOT emailed to the customer; send it from QBO.',
  };
}

// Step 2 of 2: create the previewed invoice. Post-only - never emails the customer.
async function recordInvoice(confirmToken, approvedBy) {
  const approver = requireApprover(approvedBy);
  const pending = pendingPayments.get(confirmToken);
  if (!pending || pending.kind !== 'invoice') throw new Error('Unknown invoice confirm token. Run preview_invoice first - tokens are single-use.');
  if (Date.now() - pending.createdAt > CONFIRM_TOKEN_TTL_MS) {
    pendingPayments.delete(confirmToken);
    throw new Error('Confirm token expired (10 minute limit). Run preview_invoice again.');
  }
  pendingPayments.delete(confirmToken);

  const qbo = await getQBOClient();
  const invoice = {
    CustomerRef: { value: pending.customerId },
    TxnDate: pending.txnDate,
    Line: pending.lines,
    ...(pending.docNumber ? { DocNumber: pending.docNumber } : {}),
    ...(pending.salesTermRef ? { SalesTermRef: pending.salesTermRef } : {}),
  };

  try {
    const created = await promisify(qbo, 'createInvoice', invoice);
    logWrite({ action: 'record_invoice', result: 'success', approvedBy: approver, invoiceId: created.Id, docNumber: created.DocNumber, customer: pending.customerName, total: pending.total, basedOn: pending.basedOn });
    console.error(`recordInvoice: created invoice ${created.DocNumber} for ${pending.customerName} ($${created.TotalAmt})`);
    return {
      status: 'created',
      invoiceNumber: created.DocNumber,
      invoiceId: created.Id,
      customer: pending.customerName,
      total: created.TotalAmt,
      dueDate: created.DueDate,
      sent: false,
      note: 'Invoice created in QBO but NOT emailed to the customer. Send it from QBO when ready.',
    };
  } catch (err) {
    logWrite({ action: 'record_invoice', result: 'error', approvedBy: approver, error: err.message, customer: pending.customerName, total: pending.total });
    throw err;
  }
}

// Step 2 of 2: post the payment for a previously previewed request.
// Re-checks the invoice balance right before writing in case the books moved.
async function recordPayment(confirmToken, approvedBy) {
  const approver = requireApprover(approvedBy);
  const pending = pendingPayments.get(confirmToken);
  if (!pending) throw new Error('Unknown confirm token. Run preview_payment first - tokens are single-use.');
  if (Date.now() - pending.createdAt > CONFIRM_TOKEN_TTL_MS) {
    pendingPayments.delete(confirmToken);
    throw new Error('Confirm token expired (10 minute limit). Run preview_payment again.');
  }
  pendingPayments.delete(confirmToken); // single-use, burned even on failure

  const fresh = await queryEntity('Invoice', [{ field: 'Id', value: pending.invoiceId, operator: '=' }]);
  const inv = fresh[0];
  if (!inv) throw new Error(`Invoice ${pending.invoiceNumber} no longer exists.`);
  if (inv.Balance !== pending.balanceAtPreview) {
    return {
      status: 'balance_changed',
      message: `Invoice ${pending.invoiceNumber} balance changed since preview ($${pending.balanceAtPreview} → $${inv.Balance}). Not posting - run preview_payment again.`,
    };
  }

  const qbo = await getQBOClient();
  const payment = {
    CustomerRef: { value: pending.customerId },
    TotalAmt: pending.amount,
    TxnDate: pending.txnDate,
    DepositToAccountRef: { value: pending.depositAccountId },
    Line: [{
      Amount: pending.amount,
      LinkedTxn: [{ TxnId: pending.invoiceId, TxnType: 'Invoice' }],
    }],
  };

  try {
    const created = await promisify(qbo, 'createPayment', payment);
    logWrite({ action: 'record_payment', result: 'success', approvedBy: approver, paymentId: created.Id, ...pending });
    console.error(`recordPayment: posted $${pending.amount} to invoice ${pending.invoiceNumber} (Payment Id ${created.Id})`);
    return {
      status: 'posted',
      paymentId: created.Id,
      invoice: pending.invoiceNumber,
      customer: pending.customerName,
      amountApplied: pending.amount,
      balanceRemaining: Math.round((pending.balanceAtPreview - pending.amount) * 100) / 100,
      depositedTo: pending.depositAccountName,
      paymentDate: pending.txnDate,
    };
  } catch (err) {
    logWrite({ action: 'record_payment', result: 'error', approvedBy: approver, error: err.message, ...pending });
    throw err;
  }
}

function report(qbo, reportName, options) {
  return new Promise((resolve, reject) => {
    qbo[reportName](options, (err, data) => {
      if (err) {
        const detail = safeErrorDetail(err);
        console.error(`QBO ${reportName} error:`, detail || `HTTP ${err?.statusCode || err?.status || 'unknown'}`);
        reject(new Error(detail || 'QBO report error'));
      } else {
        resolve(data);
      }
    });
  });
}

// Bank/credit-card register transactions for a date range -- Expenses, Deposits, Credit Card
// Payments, Transfers, Checks -- with Account and Split/category detail. This is the same data
// as the QBO "Transaction List by Date" report used for monthly reporting.
async function getTransactions(startDate, endDate) {
  const qbo = await getQBOClient();
  const options = {};
  if (startDate) options.start_date = startDate;
  if (endDate) options.end_date = endDate;
  const result = await report(qbo, 'reportTransactionListWithSplits', options);
  const rows = result?.Rows?.Row || [];
  console.error(`getTransactions: returned ${rows.length} rows (${startDate || 'no start'} to ${endDate || 'no end'})`);
  return result;
}

module.exports = {
  getCompanyInfo,
  queryEntity,
  getCustomers,
  getVendors,
  getInvoices,
  getBills,
  getAccounts,
  getPayments,
  getTransactions,
  getInvoiceByNumber,
  getOpenInvoices,
  getUnappliedPayments,
  getPaymentMatches,
  previewPayment,
  recordPayment,
  previewInvoice,
  recordInvoice,
};
