'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || undefined });
const client = require('../src/client');

async function run() {
  const tests = [
    { name: 'getCompanyInfo', fn: () => client.getCompanyInfo() },
    { name: 'getCustomers', fn: () => client.getCustomers(true) },
    { name: 'getVendors', fn: () => client.getVendors(true) },
    { name: 'getInvoices', fn: () => client.getInvoices() },
    { name: 'getBills', fn: () => client.getBills() },
    { name: 'getAccounts', fn: () => client.getAccounts() },
    { name: 'getPayments', fn: () => client.getPayments() },
  ];

  let passed = 0;
  let failed = 0;

  for (const t of tests) {
    try {
      const result = await t.fn();
      const count = Array.isArray(result) ? result.length : 1;
      const sample = Array.isArray(result) ? result[0] : result;
      console.log(`✅ ${t.name}: ${count} record(s)`);
      if (sample) console.log(`   Sample:`, JSON.stringify(sample).slice(0, 120));
      passed++;
    } catch (err) {
      console.log(`❌ ${t.name}: ${err.message}`);
      failed++;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
