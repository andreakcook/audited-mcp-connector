'use strict';

require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || undefined });
const express = require('express');
const { getAuthUrl, handleCallback, loadTokens } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.get('/auth/start', (_req, res) => {
  const url = getAuthUrl();
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  try {
    await handleCallback(req);
    res.send('QBO authorization successful. You can close this tab.');
  } catch (err) {
    console.error('OAuth callback error:', err);
    res.status(500).send(`Authorization failed: ${err.message}`);
  }
});

app.listen(PORT, () => {
  const tokens = loadTokens();
  if (tokens) {
    console.log(`QBO OAuth server running on port ${PORT} - Tokens found, ready.`);
  } else {
    console.log(`QBO OAuth server running on port ${PORT} - No tokens. Visit http://localhost:${PORT}/auth/start to authorize.`);
  }
});
