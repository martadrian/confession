// db.js - Upstash Redis storage (via Vercel Integration)
'use strict';

const { Redis } = require('@upstash/redis');
const crypto = require('crypto');

const TTL_HOURS   = 72;
const TTL_SECONDS = TTL_HOURS * 3600;
const MIN_POOL    = 5;

// Key conventions:
//   confession:{id}       → { id, text, createdAt } (with TTL)
//   confessions:index     → Redis Set of all active confession IDs
//   seeds:used            → Redis Set of seed hashes already inserted
//   inflight:{id}         → temporary lock key (TTL = 2 min, auto-expires)

function generateId() {
  return crypto.randomUUID();
}

function hashText(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

// Lazy Redis client — reads env vars at first use
let _redis = null;
function getRedis() {
  if (_redis) return _redis;
  const url   = process.env.KV_REST_API_URL   || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error('Redis env vars not set. Need KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).');
  }
  _redis = new Redis({ url, token });
  return _redis;
}

// ── Seed data ─────────────────────────────────────────────────────────────────
const SEEDS = [
  "I haven't spoken to my sister in four years. I don't even remember the argument, but pride keeps me silent.",
  "I pretend to be happy at my job, but every night I sit in my car for twenty minutes trying to summon the energy to walk inside my house.",
  "I deleted all my social media accounts and told everyone it was a digital detox. The truth is, looking at everyone else's happy lives made me feel like an invisible ghost.",
  "I steal small things from corporate stores. Not because I need them, but because for a split second, it makes me feel like I have control over something.",
  "I still check my ex's public playlist to see if they are listening to the songs we used to share.",
  "Everyone thinks I am the strong one in the family. I cry in the shower so nobody hears me.",
  "I lied about my college degree to get my current job. It's been five years, and I live in constant fear of being exposed.",
  "I let someone else take the blame for a mistake I made at work. They were fired, and I got promoted.",
  "I sometimes take a longer route home just to spend more time alone in the quiet.",
  "I am terrified that one day people will see me for who I really am and walk away.",
  "I haven't told anyone that I lost my savings on bad investments. They still think I have a bright future.",
  "I keep a box of letters from someone I promised to forget.",
  "I am secretly relieved that my old friend group stopped inviting me out.",
  "I bought a ticket to a city I've never been to, just to walk around where nobody knows my name.",
  "Sometimes I turn off all the lights in my house and just listen to the wind outside."
];

async function ensureSeeds() {
  const redis  = getRedis();
  const allIds = await redis.smembers('confessions:index');

  let available = 0;
  for (const id of allIds) {
    const locked = await redis.exists(`inflight:${id}`);
    if (!locked) available++;
  }

  if (available >= MIN_POOL) return;

  const needed   = MIN_POOL - available;
  let   added    = 0;
  const shuffled = [...SEEDS].sort(() => Math.random() - 0.5);

  for (const seedText of shuffled) {
    if (added >= needed) break;

    const hash = hashText(seedText);
    const used = await redis.sismember('seeds:used', hash);
    if (used) continue;

    const id = generateId();
    await redis.set(`confession:${id}`, {
      id,
      text:      seedText,
      createdAt: nowSec()
    }, { ex: TTL_SECONDS });

    await redis.sadd('confessions:index', id);
    await redis.sadd('seeds:used', hash);
    added++;
  }

  // All seeds exhausted — reset so they can cycle
  if (added < needed) {
    await redis.del('seeds:used');
    for (const seedText of shuffled) {
      if (added >= needed) break;
      const id = generateId();
      await redis.set(`confession:${id}`, {
        id,
        text:      seedText,
        createdAt: nowSec()
      }, { ex: TTL_SECONDS });
      await redis.sadd('confessions:index', id);
      await redis.sadd('seeds:used', hashText(seedText));
      added++;
    }
  }
}

// Remove stale IDs from the index (confessions whose TTL has expired)
async function pruneIndex() {
  const redis  = getRedis();
  const allIds = await redis.smembers('confessions:index');
  for (const id of allIds) {
    const exists = await redis.exists(`confession:${id}`);
    if (!exists) {
      await redis.srem('confessions:index', id);
    }
  }
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  await pruneIndex();
  await ensureSeeds();
  console.log('[DB] Vercel KV ready.');
}

// ── Maintenance (called probabilistically on each request) ────────────────────
async function runMaintenance() {
  await pruneIndex();
  await ensureSeeds();
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetch a random available confession and lock it in-flight.
 * Returns { id, text } or null.
 */
async function getNextConfession() {
  const redis  = getRedis();
  const allIds = await redis.smembers('confessions:index');
  if (!allIds || allIds.length === 0) return null;

  const shuffled = [...allIds].sort(() => Math.random() - 0.5);

  for (const id of shuffled) {
    // NX = only set if key doesn't exist — atomic lock
    const locked = await redis.set(`inflight:${id}`, 1, { ex: 120, nx: true });
    if (!locked) continue;

    const confession = await redis.get(`confession:${id}`);
    if (!confession) {
      await redis.del(`inflight:${id}`);
      await redis.srem('confessions:index', id);
      continue;
    }

    return { id: confession.id, text: confession.text };
  }

  return null;
}

async function purgeConfession(id) {
  const redis = getRedis();

  const confession = await redis.get(`confession:${id}`);
  if (confession) {
    // Overwrite with zeros briefly before deleting
    await redis.set(`confession:${id}`, { ...confession, text: '0'.repeat(280) }, { ex: 5 });
  }

  await redis.srem('confessions:index', id);
  await redis.del(`inflight:${id}`);
  await redis.del(`confession:${id}`);

  return true;
}

async function releaseConfession(id) {
  await getRedis().del(`inflight:${id}`);
}

async function addConfession(text) {
  const redis = getRedis();
  const id    = generateId();
  await redis.set(`confession:${id}`, {
    id,
    text,
    createdAt: nowSec()
  }, { ex: TTL_SECONDS });
  await redis.sadd('confessions:index', id);
  return id;
}

async function countAvailable() {
  const redis  = getRedis();
  const allIds = await redis.smembers('confessions:index');
  let count = 0;
  for (const id of allIds) {
    const locked = await redis.exists(`inflight:${id}`);
    if (!locked) count++;
  }
  return count;
}

module.exports = {
  init,
  getNextConfession,
  purgeConfession,
  releaseConfession,
  addConfession,
  countAvailable,
  runMaintenance
};
