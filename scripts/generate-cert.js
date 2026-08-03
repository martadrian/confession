// scripts/generate-cert.js
// Run once to pre-generate the self-signed TLS certificate.
// The server also does this automatically on first start if certs/ is missing.

'use strict';

const fs   = require('fs');
const path = require('path');

const CERT_DIR  = path.join(__dirname, '..', 'certs');
const CERT_FILE = path.join(CERT_DIR, 'cert.pem');
const KEY_FILE  = path.join(CERT_DIR, 'key.pem');

if (fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE)) {
  console.log('[TLS] Certificate already exists at ./certs/ — skipping generation.');
  process.exit(0);
}

const selfsigned = require('selfsigned');
const attrs = [{ name: 'commonName', value: 'localhost' }];
const opts  = { days: 365, keySize: 2048 };

console.log('[TLS] Generating self-signed certificate (2048-bit RSA, 365 days)...');
const pems = selfsigned.generate(attrs, opts);

fs.mkdirSync(CERT_DIR, { recursive: true });
fs.writeFileSync(CERT_FILE, pems.cert,    { mode: 0o600 });
fs.writeFileSync(KEY_FILE,  pems.private, { mode: 0o600 });

console.log('[TLS] Done. Files written:');
console.log('      certs/cert.pem');
console.log('      certs/key.pem');
console.log('\nWhen you open https://localhost:8443 in your browser,');
console.log('click "Advanced" → "Proceed to localhost" to accept the self-signed cert.');
