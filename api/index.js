// api/index.js - Express app exported for Vercel serverless
'use strict';

const express    = require('express');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');
const sanitizeHtml = require('sanitize-html');
const path       = require('path');

const db = require('../db');

const app = express();

// ── Security headers ──────────────────────────────────────────────────────────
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
  }
}));

// Trust Vercel's proxy so rate limiting sees the real client IP
app.set('trust proxy', 1);

// Parse JSON bodies (4kb max)
app.use(express.json({ limit: '4kb' }));

// ── Rate limiters ─────────────────────────────────────────────────────────────

// Read: 30 fetches per IP per 5 minutes
const readLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reads. The void needs a moment to breathe.' }
});

// Purge: 30 purges per IP per 5 minutes
const purgeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many purge requests.' }
});

// Write: 1 confession per IP per 5 minutes
const writeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 1,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'The void is saturated. Whisper again in a few minutes.' }
});

// ── DB init middleware ────────────────────────────────────────────────────────
// Vercel functions are stateless — we init DB on first request of each cold start
let dbInitialized = false;
let dbInitPromise  = null;

async function ensureDb(req, res, next) {
  if (dbInitialized) return next();
  if (!dbInitPromise) {
    dbInitPromise = db.init()
      .then(() => { dbInitialized = true; })
      .catch(err => {
        dbInitPromise = null; // allow retry on next request
        throw err;
      });
  }
  try {
    await dbInitPromise;
    next();
  } catch (err) {
    console.error('[DB init error]', err);
    res.status(503).json({ error: 'Database unavailable. Try again in a moment.' });
  }
}

// ── Sanitization ──────────────────────────────────────────────────────────────
function sanitizeConfession(raw) {
  if (typeof raw !== 'string') return '';

  // Strip ALL HTML — allowlist is empty (no tags permitted)
  let clean = sanitizeHtml(raw, {
    allowedTags: [],
    allowedAttributes: {}
  });

  // Remove null bytes and non-printable control characters (keep newlines/tabs)
  clean = clean.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Normalise line endings, collapse excessive whitespace
  clean = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  clean = clean.replace(/\n{3,}/g, '\n\n');
  clean = clean.replace(/[ \t]{2,}/g, ' ');

  return clean.trim().slice(0, 280);
}

// ── UUID validation ───────────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ── API Routes ────────────────────────────────────────────────────────────────

// GET /api/confessions/next
app.get('/api/confessions/next', ensureDb, readLimiter, async (req, res) => {
  try {
    // Run maintenance ~5% of the time (lightweight background cleanup without a cron)
    if (Math.random() < 0.05) db.runMaintenance().catch(console.error);

    const confession = await db.getNextConfession();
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
app.post('/api/confessions/read', ensureDb, purgeLimiter, async (req, res) => {
  const { id } = req.body || {};

  if (!id || typeof id !== 'string' || !UUID_RE.test(id.trim())) {
    return res.status(400).json({ error: 'Invalid or missing confession ID.' });
  }

  try {
    const deleted = await db.purgeConfession(id.trim());
    if (!deleted) {
      return res.status(404).json({ error: 'Confession not found or already consumed.' });
    }
    return res.json({ success: true, message: 'Permanently purged from existence.' });
  } catch (err) {
    console.error('[POST /api/confessions/read]', err);
    return res.status(500).json({ error: 'Purge failed. Try again.' });
  }
});

// POST /api/confessions/write
app.post('/api/confessions/write', ensureDb, writeLimiter, async (req, res) => {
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
    const id = await db.addConfession(clean);
    return res.json({ success: true, id });
  } catch (err) {
    console.error('[POST /api/confessions/write]', err);
    return res.status(500).json({ error: 'The void refused your whisper. Try again.' });
  }
});

// ── Static files (used when running locally, Vercel serves public/ directly) ──
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC_DIR, {
  etag: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  }
}));

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[Unhandled error]', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

// ── Local dev server (not used on Vercel) ─────────────────────────────────────
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`\n[Local] http://localhost:${PORT}`);
    console.log('[Local] Set TURSO_URL and TURSO_AUTH_TOKEN in a .env file\n');
  });
}

module.exports = app;
