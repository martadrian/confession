// api/index.js - Vercel serverless entry point
'use strict';

const express      = require('express');
const helmet       = require('helmet');
const rateLimit    = require('express-rate-limit');
const path         = require('path');

const db = require('../db');

const app = express();

// ── Security headers ──────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:     ["'self'"],
      scriptSrc:      ["'self'"],
      styleSrc:       ["'self'", 'https://fonts.googleapis.com'],
      fontSrc:        ["'self'", 'https://fonts.gstatic.com'],
      connectSrc:     ["'self'"],
      imgSrc:         ["'self'", 'data:'],
      objectSrc:      ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));

// Trust Vercel's proxy so rate limiting sees the real client IP
app.set('trust proxy', 1);

// Parse JSON bodies (4kb max)
app.use(express.json({ limit: '4kb' }));

// ── Rate limiters ─────────────────────────────────────────────────────────────
const readLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reads. The void needs a moment to breathe.' }
});

const purgeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many purge requests.' }
});

// ── DB init middleware ────────────────────────────────────────────────────────
let dbInitialized = false;
let dbInitPromise  = null;

async function ensureDb(req, res, next) {
  if (dbInitialized) return next();
  if (!dbInitPromise) {
    dbInitPromise = db.init()
      .then(() => { dbInitialized = true; })
      .catch(err => {
        dbInitPromise = null;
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
  // Strip all HTML tags and decode common HTML entities
  let clean = raw
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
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

app.get('/api/confessions/next', ensureDb, readLimiter, async (req, res) => {
  try {
    if (Math.random() < 0.05) db.runMaintenance().catch(console.error);
    // Who is reading: a whisper is never dealt back to the hand that wrote it.
    const reader = typeof req.query.author === 'string' ? req.query.author.trim() : '';
    const confession = await db.getNextConfession(
      /^[A-Za-z0-9-]{8,64}$/.test(reader) ? reader : null
    );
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

const reportLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reports. The booth needs a moment.' }
});

// No write limiter: a whisper may be cast at any time.
app.post('/api/confessions/write', ensureDb, async (req, res) => {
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
  // The hand that wrote it: an anonymous token the app invents once on the phone.
  const rawAuthor = (req.body || {}).author;
  const author = typeof rawAuthor === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(rawAuthor)
    ? rawAuthor
    : null;

  try {
    const id = await db.addConfession(clean, author);
    return res.json({ success: true, id });
  } catch (err) {
    console.error('[POST /api/confessions/write]', err);
    return res.status(500).json({ error: 'The void refused your whisper. Try again.' });
  }
});

// A reader flags a whisper. Three flags against the same whisper silence its
// author for a week, without the author ever being told.
app.post('/api/confessions/report', ensureDb, reportLimiter, async (req, res) => {
  const { id, reporter } = req.body || {};
  if (!id || typeof id !== 'string' || !UUID_RE.test(id.trim())) {
    return res.status(400).json({ error: 'Invalid or missing confession ID.' });
  }
  const cleanReporter = (typeof reporter === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(reporter))
    ? reporter
    : null;
  try {
    const result = await db.reportConfession(id.trim(), cleanReporter);
    return res.json({ success: true, reports: result.reports, silenced: result.silenced });
  } catch (err) {
    console.error('[POST /api/confessions/report]', err);
    return res.status(500).json({ error: 'The report did not reach the void.' });
  }
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[Unhandled error]', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

// ── Local dev ─────────────────────────────────────────────────────────────────
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`[Local] http://localhost:${PORT}`));
}

module.exports = app;
