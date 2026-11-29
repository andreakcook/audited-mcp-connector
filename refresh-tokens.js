'use strict';

/**
 * Force-refresh QBO tokens for every configured company.
 * Run: node refresh-tokens.js
 * Safe to re-run - only overwrites token files if refresh succeeds.
 * Add one entry per company config below.
 */

const OAuthClient = require('intuit-oauth');
const fs = require('fs');
const path = require('path');

const CONFIGS = [
  {
    label: 'qbo-sandbox (sandbox company)',
    envFile: path.join(__dirname, 'config-sandbox.env'),
    tokenFile: path.join(__dirname, 'tokens.sandbox.json'),
  },
];

function loadEnv(envFile) {
  const raw = fs.readFileSync(envFile, 'utf8');
  const env = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    env[key] = value;
  }
  return env;
}

async function refreshConfig(config) {
  console.log(`\n--- ${config.label} ---`);

  const env = loadEnv(config.envFile);
  const tokens = JSON.parse(fs.readFileSync(config.tokenFile, 'utf8'));


  const client = new OAuthClient({
    clientId: env.QBO_CLIENT_ID,
    clientSecret: env.QBO_CLIENT_SECRET,
    environment: env.QBO_ENVIRONMENT || 'sandbox',
    redirectUri: env.QBO_REDIRECT_URI,
  });

  console.log('  Refresh token: present');

  client.setToken(tokens);

  console.log('  Calling refresh...');
  const response = await client.refresh();
  const refreshed = response.getJson();

  // Preserve realmId if not returned by refresh
  if (!refreshed.realmId && tokens.realmId) {
    refreshed.realmId = tokens.realmId;
  }

  // Stamp createdAt so the MCP server's isAccessTokenValid() can accurately
  // detect expiry on the next startup instead of treating the token as fresh.
  refreshed.createdAt = Date.now();

  fs.writeFileSync(config.tokenFile, JSON.stringify(refreshed, null, 2));
  console.log('  Access token: refreshed');
  console.log(`  Refresh token expires in: ${Math.round(refreshed.x_refresh_token_expires_in / 86400)} days`);
  console.log(`  Saved to: ${config.tokenFile}`);
  console.log(`  OK`);
}

async function main() {
  let failed = false;
  for (const config of CONFIGS) {
    try {
      await refreshConfig(config);
    } catch (err) {
      console.error(`  FAILED: ${err.message}`);
      if (err.originalMessage) console.error(`  Detail: ${err.originalMessage}`);
      failed = true;
    }
  }
  if (failed) {
    console.log('\nOne or more refreshes failed. If the refresh token is expired (>100 days),');
    console.log('you must re-run the full OAuth flow: node src/index.js then visit /auth/start');
    process.exit(1);
  } else {
    console.log('\nAll tokens refreshed successfully.');
    console.log('Restart the MCP servers (or restart your MCP client) to pick up the new tokens.');
  }
}

main();
