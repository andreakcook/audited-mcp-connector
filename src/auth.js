'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || undefined });
const OAuthClient = require('intuit-oauth');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const TOKEN_PATH = path.resolve(process.env.TOKEN_STORAGE_PATH || './tokens.json');

const oauthClient = new OAuthClient({
  clientId: process.env.QBO_CLIENT_ID,
  clientSecret: process.env.QBO_CLIENT_SECRET,
  environment: process.env.QBO_ENVIRONMENT || 'sandbox',
  redirectUri: process.env.QBO_REDIRECT_URI,
});

let pendingState = null;

function getAuthUrl() {
  pendingState = crypto.randomBytes(16).toString('hex');
  return oauthClient.authorizeUri({
    scope: [OAuthClient.scopes.Accounting],
    state: pendingState,
  });
}

async function handleCallback(req) {
  if (!pendingState || req.query.state !== pendingState) {
    throw new Error('OAuth state mismatch; start again at /auth/start');
  }
  pendingState = null;
  const parseRedirect = req.url;
  const authResponse = await oauthClient.createToken(parseRedirect);
  const tokens = authResponse.getJson();
  tokens.realmId = req.query.realmId;
  saveTokens(tokens);
  return tokens;
}

function saveTokens(tokens) {
  // Always stamp createdAt so isAccessTokenValid() can accurately detect expiry
  // on the next server start. Without this, setToken() resets createdAt to now,
  // making expired tokens look fresh and bypassing the refresh branch.
  const stamped = Object.assign({}, tokens, { createdAt: Date.now() });
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(stamped, null, 2));
  console.log('Tokens saved successfully.');
}

function loadTokens() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  const raw = fs.readFileSync(TOKEN_PATH, 'utf8');
  return JSON.parse(raw);
}

async function getValidToken() {
  const tokens = loadTokens();
  if (!tokens) throw new Error('No QBO tokens found. Run /auth/start to authorize.');

  oauthClient.setToken(tokens);

  // Refresh if within 5 minutes of expiry
  if (oauthClient.isAccessTokenValid()) {
    return oauthClient.getToken().access_token;
  }

  console.error('QBO access token expired - refreshing...');
  const refreshResponse = await oauthClient.refresh();
  const refreshed = refreshResponse.getJson();
  // Preserve realmId across refreshes - the refresh response doesn't include it,
  // and dropping it leaves consumers without the company id.
  if (!refreshed.realmId && tokens.realmId) refreshed.realmId = tokens.realmId;
  saveTokens(refreshed);
  return refreshed.access_token;
}

module.exports = { getAuthUrl, handleCallback, getValidToken, loadTokens };
