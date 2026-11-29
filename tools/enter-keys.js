'use strict';

/**
 * One-shot localhost form for entering Intuit app credentials into a config file.
 *
 * Usage:  node tools/enter-keys.js ./config-<name>.env
 *
 * Serves a single form on http://localhost:3939, writes the submitted values into the
 * given config file (creating it from .env.example if it does not exist), then exits.
 * The secret never passes through chat, a terminal history line, or a commit.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');

const PORT = 3939;
const target = process.argv[2];
if (!target) {
  console.error('Usage: node tools/enter-keys.js <path-to-config.env>');
  process.exit(1);
}
const configPath = path.resolve(target);
const examplePath = path.resolve(__dirname, '..', '.env.example');

const FIELDS = ['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'QBO_COMPANY_ID', 'QBO_REDIRECT_URI', 'QBO_ENVIRONMENT', 'MCP_SERVER_NAME'];

function readEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return env;
}

function writeEnv(file, values) {
  const base = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fs.readFileSync(examplePath, 'utf8');
  const seen = new Set();
  const out = base.split('\n').map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    const eq = t.indexOf('=');
    if (eq === -1) return line;
    const key = t.slice(0, eq).trim();
    if (key in values && values[key] !== '') {
      seen.add(key);
      return `${key}=${values[key]}`;
    }
    seen.add(key);
    return line;
  });
  for (const [k, v] of Object.entries(values)) {
    if (!seen.has(k) && v !== '') out.push(`${k}=${v}`);
  }
  fs.writeFileSync(file, out.join('\n'), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

const existing = readEnv(configPath);
const app = express();
app.use(express.urlencoded({ extended: false }));

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

app.get('/', (_req, res) => {
  const rows = FIELDS.map((f) => {
    const type = f === 'QBO_CLIENT_SECRET' ? 'password' : 'text';
    const val = f === 'QBO_CLIENT_SECRET' ? '' : escapeHtml(existing[f] || '');
    const hint = f === 'QBO_CLIENT_SECRET' && existing[f] ? ' (leave blank to keep current)' : '';
    return `<label>${f}${hint}<input name="${f}" type="${type}" value="${val}" autocomplete="off"></label>`;
  }).join('');
  res.send(`<!doctype html><meta charset="utf-8"><title>QBO connector keys</title>
<style>body{font-family:system-ui;max-width:560px;margin:3rem auto;padding:0 1rem}label{display:block;margin:.8rem 0;font-size:.9rem}input{display:block;width:100%;padding:.5rem;margin-top:.25rem;font-family:monospace}button{padding:.6rem 1.2rem;margin-top:1rem}code{background:#eee;padding:.1rem .3rem}</style>
<h2>Enter Intuit app credentials</h2>
<p>Writing to <code>${escapeHtml(configPath)}</code>. This page serves once and the server exits after submit.</p>
<form method="post">${rows}<button type="submit">Save and exit</button></form>`);
});

app.post('/', (req, res) => {
  const values = {};
  for (const f of FIELDS) values[f] = (req.body[f] || '').trim();
  try {
    writeEnv(configPath, values);
    res.send('<p style="font-family:system-ui">Saved. You can close this tab.</p>');
    console.log(`Saved credentials to ${configPath} (mode 600). Exiting.`);
  } catch (err) {
    res.status(500).send(`<p>Failed: ${escapeHtml(err.message)}</p>`);
    console.error('Write failed:', err.message);
  }
  setTimeout(() => process.exit(0), 300);
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Open http://localhost:${PORT} to enter keys for ${path.basename(configPath)}. Server exits after one submit.`);
});
