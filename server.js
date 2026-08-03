'use strict';

const https = require('https');
const http  = require('http');
const fs    = require('fs');
const path  = require('path');

const express      = require('express');
const helmet       = require('helmet');
const compression  = require('compression');
const rateLimit    = require('express-rate-limit');
const DOMPurify    = require('isomorphic-dompurify');

const db = require('./db');

// db.init() is async — we start servers only after DB is ready
let dbReady = false;

// Middleware to reject requests before DB is ready
function requireDb(req, res, next) {
  if (!dbReady) return res.status(503).json({ error: 'Server is starting up. Try again in a moment.' });
  next();
}

// ── TLS certificate loading ───────────────────────────────────────────────────
const CERT_DIR  = path.join(__dirname, 'certs');
const CERT_FILE = path.join(CERT_DIR, 'cert.pem');
const KEY_FILE  = path.join(CERT_DIR, 'key.pem');

function loadOrGenerateCert() {
  if (fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE)) {
    return {
      cert: fs.readFileSync(CERT_FILE),
      key:  fs.readFileSync(KEY_FILE)
    };
  }

  console.log('[TLS] No certificate found — generating self-signed cert...');
  const selfsigned = require('selfsigned');
  const attrs = [{ name: 'commonName', value: 'localhost' }];
  const opts  = { days: 365, keySize: 2048 };
  const pems  = selfsigned.generate(attrs, opts);

  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(CERT_FILE, pems.cert, { mode: 0o600 });
  fs.writeFileSync(KEY_FILE,  pems.private, { mode: 0o600 });
  console.log('[TLS] Self-signed certificate saved to ./certs/');

  return { cert: pems.cert, key: pems.private };
}

// ── Express app ───────────────────────────────────────────────────────────────
const app = express();

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc:  ["'self'"],
      styleSrc:   ["'self'", 'https://fonts.googleapis.com'],
      fontSrc:    ["'self'", 'https://fonts.gstatic.com'],
      connectSrc: ["'self'"],
      imgSrc:     ["'self'", 'data:'],
      objectSrc:  ["'none'"],
      frameAncestors: ["'none'"]
    }
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true
  }
}));

// Compress responses
app.use(compression());

// Parse JSON bodies (limit to 4kb — confessions are max 280 chars)
app.use(express.json({ limit: '4kb' }));

// ── Rate limiters ─────────────────────────────────────────────────────────────

// Read limiter: max 30 confession fetches per 5 minutes per IP
// Prevents draining the pool via rapid GET + purge loop
const readLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reads. The void needs a moment to breathe.' }
});

// Purge limiter: max 30 purges per 5 minutes per IP
const purgeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many purge requests.' }
});

// Write limiter: max 1 confession per 5 minutes per IP
const writeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 1,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'The void is saturated. Whisper again in a few minutes.' }
});

// ── Sanitization ──────────────────────────────────────────────────────────────
/**
 * Allowlist-based sanitization:
 * 1. DOMPurify strips all HTML/JS entirely (no tags allowed).
 * 2. Collapse whitespace sequences.
 * 3. Enforce hard length cap.
 * 4. Block null bytes and control characters.
 */
function sanitizeConfession(raw) {
  if (typeof raw !== 'string') return '';

  // Strip ALL HTML — no tags are meaningful in a confession
  let clean = DOMPurify.sanitize(raw, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] });

  // Remove null bytes and non-printable control characters (except newlines/tabs)
  clean = clean.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Collapse excessive whitespace / line breaks
  clean = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  clean = clean.replace(/\n{3,}/g, '\n\n');
  clean = clean.replace(/[ \t]{2,}/g, ' ');

  // Trim and enforce cap
  clean = clean.trim().slice(0, 280);

  return clean;
}

// ── API Routes ────────────────────────────────────────────────────────────────

// GET /api/confessions/next
// Returns a random available confession and marks it in-flight.
app.get('/api/confessions/next', requireDb, readLimiter, (req, res) => {
  try {
    const confession = db.getNextConfession();
    if (!confession) {
      return res.status(404).json({
        error: 'The void is quiet. There are no secrets left to absorb right now.'
      });
    }
    return res.json({ id: confession.id, text: confession.text });
  } catch (err) {
    console.error('[GET /api/confessions/next]', err);
    return res.status(500).json({ error: 'The void is unreachable. Try again.' });
  }
});

// POST /api/confessions/read
// Securely purges a confession after the user has absorbed it.
app.post('/api/confessions/read', requireDb, purgeLimiter, (req, res) => {
  const { id } = req.body || {};

  if (!id || typeof id !== 'string' || id.trim().length === 0) {
    return res.status(400).json({ error: 'Missing confession ID.' });
  }

  // Validate ID format (UUID v4)
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(id.trim())) {
    return res.status(400).json({ error: 'Invalid confession ID format.' });
  }

  try {
    const deleted = db.purgeConfession(id.trim());
    if (!deleted) {
      return res.status(404).json({
        error: 'Confession not found or already consumed.'
      });
    }
    return res.json({ success: true, message: 'Permanently purged from existence.' });
  } catch (err) {
    console.error('[POST /api/confessions/read]', err);
    return res.status(500).json({ error: 'Purge failed. Try again.' });
  }
});

// POST /api/confessions/write
// Sanitizes and stores a new confession.
app.post('/api/confessions/write', requireDb, writeLimiter, (req, res) => {
  const rawText = (req.body || {}).text;

  if (!rawText || typeof rawText !== 'string') {
    return res.status(400).json({ error: 'A whisper cannot be empty.' });
  }

  const clean = sanitizeConfession(rawText);

  if (clean.length === 0) {
    return res.status(400).json({ error: 'A whisper cannot be empty after cleaning.' });
  }

  if (clean.length > 280) {
    return res.status(400).json({ error: 'Your secret is too long. 280 characters maximum.' });
  }

  try {
    const id = db.addConfession(clean);
    return res.json({ success: true, id });
  } catch (err) {
    console.error('[POST /api/confessions/write]', err);
    return res.status(500).json({ error: 'The void refused your whisper. Try again.' });
  }
});

// ── Static file serving ───────────────────────────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR, {
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    // Cache static assets for 1 hour, but never cache HTML
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  }
}));

// Catch-all: serve index.html for any unknown path (SPA fallback)
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[Unhandled error]', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

// ── Start servers ─────────────────────────────────────────────────────────────
const HTTPS_PORT = process.env.PORT || 8443;
const HTTP_PORT  = 8080;

async function startServer() {
  // Init DB first (sql.js is async)
  await db.init();
  dbReady = true;

  const tlsOptions = loadOrGenerateCert();

  // HTTPS — primary server
  const httpsServer = https.createServer(tlsOptions, app);
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`\n╔══════════════════════════════════════════════╗`);
    console.log(`║   The Digital Confessional Booth             ║`);
    console.log(`║   HTTPS: https://localhost:${HTTPS_PORT}           ║`);
    console.log(`╚══════════════════════════════════════════════╝\n`);
  });

  // HTTP — redirects all traffic to HTTPS
  const httpRedirectApp = express();
  httpRedirectApp.use((req, res) => {
    const host = (req.headers.host || `localhost:${HTTPS_PORT}`).replace(/:\d+$/, '');
    res.redirect(301, `https://${host}:${HTTPS_PORT}${req.url}`);
  });
  http.createServer(httpRedirectApp).listen(HTTP_PORT, () => {
    console.log(`[HTTP ] Redirect server on http://localhost:${HTTP_PORT} → HTTPS`);
  });

  // Graceful shutdown
  function shutdown() {
    console.log('\n[Server] Shutting down gracefully...');
    httpsServer.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT',  shutdown);
}

startServer().catch(err => {
  console.error('[Fatal] Server failed to start:', err);
  process.exit(1);
});
