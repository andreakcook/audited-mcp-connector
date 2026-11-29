'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || undefined });
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const client = require('./client');

const server = new McpServer({
  name: process.env.MCP_SERVER_NAME || 'qbo-mcp',
  version: '1.0.0',
});

function handleError(err) {
  return {
    content: [{ type: 'text', text: `Error: ${err.message}` }],
    isError: true,
  };
}

function ok(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

server.tool('get_company_info', 'Returns QuickBooks company info including name, address, and currency.', {}, async () => {
  try {
    return ok(await client.getCompanyInfo());
  } catch (err) {
    return handleError(err);
  }
});

server.tool(
  'get_customers',
  'Returns QuickBooks customer list.',
  { active_only: z.boolean().default(true).describe('If true, returns only active customers') },
  async ({ active_only }) => {
    try {
      return ok(await client.getCustomers(active_only));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_vendors',
  'Returns QuickBooks vendor list.',
  { active_only: z.boolean().default(true).describe('If true, returns only active vendors') },
  async ({ active_only }) => {
    try {
      return ok(await client.getVendors(active_only));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_invoices',
  'Returns QuickBooks invoices (AR - billed to customers).',
  { since_date: z.string().optional().describe('Filter to invoices on or after this date (YYYY-MM-DD)') },
  async ({ since_date }) => {
    try {
      return ok(await client.getInvoices(since_date || null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_bills',
  'Returns QuickBooks bills (AP - amounts owed to vendors).',
  { since_date: z.string().optional().describe('Filter to bills on or after this date (YYYY-MM-DD)') },
  async ({ since_date }) => {
    try {
      return ok(await client.getBills(since_date || null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_accounts',
  'Returns the QuickBooks chart of accounts (account definitions, not transactions).',
  {},
  async () => {
    try {
      return ok(await client.getAccounts());
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_payments',
  'Returns QuickBooks payments received from customers.',
  { since_date: z.string().optional().describe('Filter to payments on or after this date (YYYY-MM-DD)') },
  async ({ since_date }) => {
    try {
      return ok(await client.getPayments(since_date || null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_transactions',
  'Returns bank/credit-card register transactions for a date range - Expenses, Deposits, Credit Card Payments, ' +
  'Transfers, Checks - with Account and Split/category detail for each row. This is the same data as the QBO ' +
  '"Transaction List by Date" report and is the primary tool for expense categorization and monthly reporting (categorize by the ' +
  'Split field, treat card-name-as-split rows and Owner\'s Draw/SEP as transfers, not real expenses).',
  {
    start_date: z.string().describe('Start of the date range, YYYY-MM-DD'),
    end_date: z.string().describe('End of the date range, YYYY-MM-DD'),
  },
  async ({ start_date, end_date }) => {
    try {
      return ok(await client.getTransactions(start_date, end_date));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_invoice_by_number',
  'Looks up an invoice by its invoice number (DocNumber - the number printed on the invoice). ' +
  'Returns customer, amounts, balance, and status. May return multiple records since QBO does not ' +
  'enforce invoice-number uniqueness - if it does, do not guess; show all matches.',
  { invoice_number: z.string().describe('The invoice number as shown on the invoice (DocNumber)') },
  async ({ invoice_number }) => {
    try {
      return ok(await client.getInvoiceByNumber(invoice_number));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_open_invoices',
  'Returns all invoices with an open balance, with aging buckets (current / 1-30 / 31-60 / 61-90 / 90+) ' +
  'and totals per bucket. The AR at-a-glance view: who owes what and how overdue it is.',
  {},
  async () => {
    try {
      return ok(await client.getOpenInvoices());
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_unapplied_payments',
  'Returns customer payments that have money not yet applied to any invoice (UnappliedAmt > 0). ' +
  'These are received funds sitting unmatched - the starting point for payment-to-invoice matching.',
  {},
  async () => {
    try {
      return ok(await client.getUnappliedPayments());
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'get_payment_matches',
  'For a date range, shows which payments were applied to which invoices (with invoice numbers and ' +
  'amounts), plus the orphans on both sides: payments with unapplied amounts and invoices still open. ' +
  'The reconciliation view for invoice matching.',
  {
    start_date: z.string().optional().describe('Payments on or after this date, YYYY-MM-DD'),
    end_date: z.string().optional().describe('Payments on or before this date, YYYY-MM-DD'),
  },
  async ({ start_date, end_date }) => {
    try {
      return ok(await client.getPaymentMatches(start_date || null, end_date || null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'preview_payment',
  'Step 1 of 2 for posting a customer payment against an invoice. Validates the invoice number and ' +
  'amount, applies policy (partials allowed; overpayments and already-paid invoices rejected; duplicate ' +
  'invoice numbers surfaced, never guessed), and returns a human-readable preview plus a confirm_token. ' +
  'NEVER writes to QuickBooks. Always show the preview to the user and get their explicit go-ahead ' +
  'before calling record_payment.',
  {
    invoice_number: z.string().describe('The invoice number as shown on the invoice (DocNumber)'),
    amount: z.number().positive().describe('Payment amount in dollars'),
    payment_date: z.string().optional().describe('Payment date YYYY-MM-DD; defaults to today'),
  },
  async ({ invoice_number, amount, payment_date }) => {
    try {
      return ok(await client.previewPayment(invoice_number, amount, payment_date || null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'record_payment',
  'Step 2 of 2: POSTS a payment to QuickBooks (writes to the books). Requires a confirm_token from a ' +
  'preview_payment call (single-use, expires in 10 minutes). Only call after the user has seen the ' +
  'preview and explicitly confirmed. Deposits to Undeposited Funds. Re-verifies the invoice balance ' +
  'before writing and aborts if it changed since the preview. Every write is logged with approved_by.',
  {
    confirm_token: z.string().describe('The confirm_token returned by preview_payment'),
    approved_by: z.string().min(1).describe('Name of the person who saw the preview and approved this write; recorded on the audit row'),
  },
  async ({ confirm_token, approved_by }) => {
    try {
      return ok(await client.recordPayment(confirm_token, approved_by));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'preview_invoice',
  'Step 1 of 2 for creating a customer invoice. Builds the invoice from the customer\'s most recent ' +
  'invoice (same items and structure; amount override allowed on single-line invoices), auto-assigns ' +
  'the next number in the books\' YYYY-NNNN sequence, inherits the customer\'s terms, and returns a ' +
  'preview plus confirm_token. NEVER writes. Ambiguous customer names are surfaced, never guessed. ' +
  'Always show the preview and get explicit user approval before record_invoice.',
  {
    customer_name: z.string().describe('Customer name or unambiguous fragment (e.g. "Acme Supply")'),
    amount: z.number().positive().optional().describe('Override amount (single-line invoices only); omit to repeat last invoice exactly'),
    memo: z.string().optional().describe('Line description override; omit to reuse the last invoice\'s'),
    invoice_date: z.string().optional().describe('Invoice date YYYY-MM-DD; defaults to today'),
  },
  async ({ customer_name, amount, memo, invoice_date }) => {
    try {
      return ok(await client.previewInvoice(customer_name, amount ?? null, memo ?? null, invoice_date ?? null));
    } catch (err) {
      return handleError(err);
    }
  }
);

server.tool(
  'record_invoice',
  'Step 2 of 2: CREATES the previewed invoice in QuickBooks (writes to the books). Requires a ' +
  'confirm_token from preview_invoice (single-use, 10-minute expiry). Only call after the user ' +
  'explicitly approves the preview. Post-only: the invoice is NOT emailed to the customer - sending ' +
  'happens from QBO. Every write is logged with approved_by.',
  {
    confirm_token: z.string().describe('The confirm_token returned by preview_invoice'),
    approved_by: z.string().min(1).describe('Name of the person who saw the preview and approved this write; recorded on the audit row'),
  },
  async ({ confirm_token, approved_by }) => {
    try {
      return ok(await client.recordInvoice(confirm_token, approved_by));
    } catch (err) {
      return handleError(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${process.env.MCP_SERVER_NAME || 'qbo-mcp'} ready.`);
}

main().catch((err) => {
  console.error('QBO MCP Server failed to start:', err);
  process.exit(1);
});
