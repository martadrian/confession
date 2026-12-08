// db.js - Upstash Redis storage
'use strict';

const { Redis } = require('@upstash/redis');
const crypto = require('crypto');

// A whisper nobody chose to read is erased after three days, on its own.
const TTL_HOURS   = 72;
const TTL_SECONDS = TTL_HOURS * 3600;
const MIN_POOL    = 60;

// Whispers written by real people, kept apart from the permanent ones so that a
// human whisper is always dealt before a permanent one.
const HUMAN_KEY   = 'confessions:human';

// Five distinct readers must report a whisper before its hand is silenced.
const REPORTS_TO_SILENCE = 5;
const SILENCE_SECONDS    = 7 * 24 * 3600;
// A single reader may report at most this many whispers per day.
const REPORTS_PER_READER_PER_DAY = 5;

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
  "Sometimes I turn off all the lights in my house and just listen to the wind outside.",
  "I told my mother I was fine with her selling the house. I cried in the parking lot after we signed the papers.",
  "I keep my father's last voicemail and play it when I can't sleep, even though hearing his voice makes it worse.",
  "I missed my best friend's wedding on purpose because I couldn't stand to watch her be chosen.",
  "I only visit my grandmother when I need to feel like a good person.",
  "I told everyone my promotion was based on merit. It was because I knew something about my boss.",
  "I have a savings account my husband doesn't know about. It isn't escape money. It's proof that I could.",
  "I pretend to forget birthdays so I don't have to spend money on gifts.",
  "I have imagined my own funeral and was disappointed by who I thought would show up.",
  "I have been paying for my ex's music subscription for two years so I can see what they listen to.",
  "My daughter thinks I'm strict. I'm just terrified she'll end up like me.",
  "I told my landlord the mould was fixed. I painted over it.",
  "I read my partner's messages while they shower. I have never found anything and I hate myself for looking.",
  "I have never told anyone that I don't actually like dogs. I have owned three.",
  "I keep a list of everyone who has hurt me. I look at it when I'm low and I feel better.",
  "I dropped out of university in my final year and have told the story so many ways I've lost track.",
  "When my mother asks if I'm eating, I lie, and then I don't eat.",
  "I gave my brother money I told him was a gift, and I hold it over him in my head every time he disappoints me.",
  "I earned more at twenty-four than my father ever did, and I've never told him because I don't want to take that from him.",
  "I am the one who told the family about my uncle. Half of them still don't speak to me. I would do it again.",
  "I keep a photo of a house I'll never afford and look at it like a person.",
  "I fake being busy so nobody asks me what's actually going on.",
  "I told my girlfriend I was helping a friend move. I was at my mother's grave.",
  "I resent my younger brother for being forgiven for things I was punished for.",
  "I know my best friend is marrying the wrong person and I've decided to bring a good speech instead of the truth.",
  "I don't miss my childhood friend who died. Everyone else does. I just remember why I stopped calling.",
  "I once let a stranger believe a lie about me because the true version was sadder.",
  "I have a folder of drafts I'll never send, mostly addressed to my father.",
  "I keep the ring my ex gave me in my bag, and I tell myself it's because the box doesn't fit anywhere.",
  "I laugh at jokes I don't find funny because I'm afraid of the silence that follows honesty.",
  "I have been the other person twice and told myself both times that I was different.",
  "I told my sister her dress was beautiful. It wasn't. I said it because she looked happy.",
  "I have never forgiven my mother for something she doesn't know she did.",
  "I gave up on a friendship because she got a life that didn't include me, and I called it growth.",
  "I search my own name to make sure the old article is still gone.",
  "I am in my thirties and I still lie about how much I sleep.",
  "I cried at my own graduation, not from pride but because I knew I'd faked my way through.",
  "I keep a t-shirt of my late brother's that I have never worn and never washed.",
  "I feel more myself in hotel rooms than in my own home.",
  "I told my daughter she can tell me anything, and then I reacted badly, and now she doesn't.",
  "I stopped calling my grandfather because it was too painful to hear him slowly disappear.",
  "I earn a good living convincing people to buy things they don't need, and it's starting to show in my face.",
  "I said I'd remember him from the good years. I mostly remember the hospital smell.",
  "I have been pretending to be a morning person for eleven years for a job I don't like.",
  "I checked my ex's profile the night before my wedding. I never told my wife.",
  "I let my wife think our financial problems were her fault for a year.",
  "I am the one who taught my little brother to lie to our mother. He's better at it than I ever was.",
  "I have never once felt like the age I say I am.",
  "I smile in family photos so that later I can prove I was there.",
  "I still sleep on one side of the bed.",
  "I told my best friend she was brave for leaving. I was jealous that she got to go.",
  "I write letters to my future self, and they are mostly apologies.",
  "I use my father's aftershave so I can smell him, and then I can't leave the bathroom for an hour.",
  "I have faked a stomach bug to avoid a funeral. Two funerals.",
  "I keep every message where someone said they were proud of me in a folder called proof.",
  "I don't know who I would be if nobody was watching.",
  "I used to think I was a good listener. I was just quiet and waiting to speak.",
  "I never told anyone that I was relieved when my father left, and I carried the guilt of that relief for ten years.",
  "I tell my children the ending of every story so they'll stop talking sooner.",
  "I bought a guitar to become a new person, and it lives in a cupboard.",
  "I broke someone's heart and only understood it years later when it happened to me.",
  "I hide food I don't want to share. I hide it from a person who has never taken anything from me.",
  "I'm scared that the version of me people like is a performance I can no longer stop doing.",
  "I told my mother her cooking was fine and then threw it out.",
  "I forward good news to other people faster than I feel it myself.",
  "I have a scar I say came from football. It came from a night I don't talk about.",
  "My biggest regret is a sentence I didn't say at a dinner table in 2016.",
  "I keep the spare key to an apartment I have no reason to enter.",
  "I screenshotted a compliment from a stranger and reread it more than letters from people who love me.",
  "I let my younger self down and I am still negotiating the terms of that.",
  "I tell people I don't remember my nightmares. I remember all of them.",
  "I invited someone to my wedding because I needed the gift count, not the person.",
  "I have never told my partner that I sing in the car in the morning to prepare myself for being liked.",
  "I once pretended not to see a friend in public because I didn't have the energy to be kind.",
  "I have rehearsed my own apology for years and never given it.",
  "I write in a diary addressed to my mother so she'll know I was paying attention.",
  "I use my sister's tragedy as an excuse not to try. She was braver than me and she's gone.",
  "I lie about where I'm from because the truth invites questions I can't answer.",
  "I stopped wearing colour the year my son was in hospital, and I never started again.",
  "I read the news hoping something falls apart in a way that makes the rest of my life look normal.",
  "I have been doing my job badly for years and nobody has noticed. That scares me more than getting fired.",
  "I let everyone think I'm fine with a joke, and I have gotten very good at the timing of it.",
  "I don't miss my father, and my siblings think I'm cold. I'm doing the remembering they refuse to do.",
  "I want to be admired more than I want to be known.",
  "I pretend my phone is dead so I can leave early.",
  "I gave my ex back their books but kept the note inside one of them.",
  "I started smoking again and hide it in my gym bag.",
  "I told my family I was doing better. I check my phone for a message from someone who has blocked me.",
  "I have never told anyone that the thing that broke me was not a big event. It was a Tuesday.",
  "I laugh at my own flaws first so nobody else gets the satisfaction.",
  "I still check whether the person who bullied me is unhappy.",
  "I told my sister she'd be fine when she asked for real help. She didn't ask again.",
  "My wife thinks I'm indifferent. I'm listening to everything and I can't find the words.",
  "I keep a suitcase half packed because it feels safer than deciding to stay.",
  "I paid for sex once. She asked what I wanted and I said I wanted someone to know my name.",
  "I made my son change schools because of my ego, not his needs.",
  "I keep a screenshot of a job I didn't take to remind myself I had options.",
  "I am kinder to strangers than to the people who would forgive me anything.",
  "I gave up on my art because someone I loved wasn't respectful of it, and I blamed them for years.",
  "I hide my accent in meetings and I hate that it works.",
  "I haven't touched my father's money, and it has been sitting there like a judgement.",
  "I fell in love with someone in a group chat I have never met.",
  "I'm the one who hid the keys so my friend wouldn't drive that night. She still thinks she lost them.",
  "I spend hours looking at other people's gardens.",
  "I don't tell people about my brother because it makes their faces change.",
  "I collect apologies in my head from people who have no idea they owe me one.",
  "I told a lie at a funeral that everyone remembers as a lovely story.",
  "My best years were years I didn't know were my best, and I was annoyed the whole time.",
  "I cried at a stranger's wedding film and not at my own wedding.",
  "I am quietly sure that I was an accident nobody spoke about.",
  "I keep a bag of my daughter's baby clothes and I tell myself I'm keeping it for her.",
  "I have ignored a call from my father four times this week and then felt relief.",
  "I tell everyone I'm an only child. I have a brother who is alive and unwell.",
  "I have never told my husband about the day I sat in a hospital corridor waiting for news that never came.",
  "I feel guilty for being happy since someone I loved didn't get to be.",
  "I pretend not to care about my looks and I check them constantly.",
  "I said yes to a job for the money and lost the person I was when I was poor and hopeful.",
  "I have kept a friendship alive out of guilt and it is exhausting both of us.",
  "I feel more at home with strangers than with my own family, and I've stopped feeling sorry about it.",
  "I called in sick on the day of my friend's exhibit. I wasn't sick.",
  "I know where my mother hides her savings and I have counted them.",
  "I am still angry at a teacher who has been dead for fifteen years.",
  "I don't want to be forgiven. I want to be remembered.",
  "I told my father I'd forgiven him and then moved to another city.",
  "I keep a running list in my head of things I'm owed and it is exhausting to carry.",
  "I used to be the one who stayed after everyone left. Now I leave first.",
  "I have an old voice note of my son laughing. I only open it on bad days, because if I listened too often I would never work again.",
  "I never told my ex that he was the only person who ever made me feel boring in a good way.",
  "I'm the reason we don't talk and I let her carry that alone for a decade.",
  "I write down things I'm grateful for so the list gets longer, though I don't feel most of it.",
  "I have never told anyone what I did the year I lost the apartment, and I would rather be lied about.",
  "I put my mother in a home and told my friends it was her choice.",
  "I still call my late wife's phone to hear her recorded greeting.",
  "I keep a strand of my own hair from the year I was very sick.",
  "I told my daughter she can be anything and then hid my face when she said she wanted to be like me.",
  "I'm afraid my gift is only impressive to people who don't know anything about it.",
  "I check my mother's blood pressure numbers because I'm preparing for something I can't stop.",
  "I said something unforgivable to a friend in 2019 and I keep the silence going because I can't apologise properly.",
  "I go to a church I don't believe in for the singing, and I tell people I go for the community.",
  "I keep my salary a secret even from myself, in the sense that I have never looked at the real number.",
  "I treat strangers gently because it is the only untested measure of who I am.",
  "I haven't deleted my ex's number and I don't know how to say the reason out loud.",
  "I have told the same story about my childhood two hundred times and never once ended it the way it actually happened.",
  "I buy things to have proof that I can.",
  "I feel safer when the house is messy, and that worries me.",
  "I never told my sister that I was the one who told, and she spent a whole summer being blamed.",
  "I want to be remembered as good, and I have done things purely for that, so they don't count.",
  "I gave my son a name I didn't love so my father-in-law would respect me.",
  "I have never told anyone that I don't believe the diagnosis they gave me, and I'm almost glad, because it means I still know my own body.",
  "I'm the one who suggested we open the relationship, and I have regretted it in silence for four years.",
  "I keep my phone face down but I check it every minute.",
  "I don't remember his face anymore but I still dream in his kitchen.",
  "I let a cat die in the road because I didn't want to touch it, and I think about it more than any person I've lost.",
  "I look through photos of my ex's new family and I'm not sad. I'm surprised the wallpaper is the same.",
  "I told everyone I was going to leave my job in the spring. It has been four springs.",
  "I am afraid of the day my mother reads the letters I never sent.",
  "I have made another person's success my reason to hate them, and it is a lot of work.",
  "I write better when I'm sad, so part of me protects the sadness.",
  "I lied about my age to my current partner and I don't want to be the person who corrects it now.",
  "I paid for a stranger's groceries once and told two years' worth of people about it.",
  "I miss my old apartment more than any person who lived in it.",
  "I never told my friend that the dog that died was mine to look after, and I lied about where she went.",
  "I get angry at funerals because I can't ask the questions I saved.",
  "I keep a secret about a family member that would end a marriage, and it is eating my ability to sit in the room.",
  "I have always been the funny one and recently realised it's a way of being allowed to stay.",
  "I tell my husband the house is clean when I have just closed the doors on it.",
  "I keep a photo of the person I was before the weight, and I have never shown it to anyone.",
  "I don't visit the grave. I drive past it slowly.",
  "I'm still paying for a course I'll never finish because giving up formally would be admitting something.",
  "I dream about leaving mid conversation and my body does it before I decide.",
  "I have been the person who says no pressure and then applies pressure.",
  "I know my friend is in a bad marriage and I keep my door open in a way that means nothing.",
  "I keep a list of things I'll do when I'm not tired.",
  "I told a woman I was a painter when I was painting her apartment.",
  "I'm the reason my town knows something that should have stayed inside that house.",
  "I lie about being an orphan because the real story isn't mine to tell.",
  "I have a good life and a belief that it is borrowed.",
  "I take money from my company's petty cash a little at a time, mostly to know whether anyone is looking.",
  "I keep a ring I found in a taxi and tell people it was my grandmother's.",
  "I once let my child cry to prove a point about being strong, and I lost the point.",
  "I mow the lawn of the house next door because the woman there is alone and I have never spoken to her.",
  "I never told my brother that I was the one who broke the window in 2009, and he paid for it.",
  "I make my mother-in-law feel stupid in front of her son, and I tell myself someone should.",
  "I have rehearsed how I would react to my mother's death for years, and the rehearsal is not preparing me.",
  "I don't want to go home for Christmas and I've already pencilled in an excuse.",
  "I am writing this hoping a stranger will read it, and I am terrified someone I know will."
];

async function ensureSeeds() {
  const redis  = getRedis();
  const allIds = await redis.smembers('confessions:index');
  const human  = new Set(await redis.smembers(HUMAN_KEY));

  // Only the permanent whispers count towards the pool: human ones come and go.
  let available = 0;
  for (const id of allIds) {
    if (human.has(id)) continue;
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
      await redis.srem(HUMAN_KEY, id);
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
 * Deals one whisper from a set of candidate ids, locking it in-flight.
 * A whisper written by the reader is always skipped: nobody is shown their own.
 */
async function dealFrom(redis, ids, readerAuthor) {
  if (!ids || ids.length === 0) return null;
  const shuffled = [...ids].sort(() => Math.random() - 0.5);

  for (const id of shuffled) {
    // NX = only set if key doesn't exist — atomic lock
    const locked = await redis.set(`inflight:${id}`, 1, { ex: 120, nx: true });
    if (!locked) continue;

    const confession = await redis.get(`confession:${id}`);
    if (!confession) {
      await redis.del(`inflight:${id}`);
      await redis.srem('confessions:index', id);
      await redis.srem(HUMAN_KEY, id);
      continue;
    }

    // Their own whisper: give the lock back and keep looking.
    if (readerAuthor && confession.author && confession.author === readerAuthor) {
      await redis.del(`inflight:${id}`);
      continue;
    }

    return { id: confession.id, text: confession.text };
  }

  return null;
}

/**
 * Fetch a random available confession and lock it in-flight.
 *
 * Real whispers go first. The permanent ones are only the last resort, for when
 * nobody has written anything that this reader is allowed to see.
 */
async function getNextConfession(readerAuthor) {
  const redis = getRedis();

  const human = await dealFrom(redis, await redis.smembers(HUMAN_KEY), readerAuthor);
  if (human) return human;

  const all  = await redis.smembers('confessions:index');
  const humanSet = new Set(await redis.smembers(HUMAN_KEY));
  const seeds = all.filter(id => !humanSet.has(id));

  return dealFrom(redis, seeds, readerAuthor);
}

async function purgeConfession(id) {
  const redis = getRedis();

  const confession = await redis.get(`confession:${id}`);
  if (confession) {
    // Overwrite with zeros briefly before deleting
    await redis.set(`confession:${id}`, { ...confession, text: '0'.repeat(280) }, { ex: 5 });
  }

  await redis.srem('confessions:index', id);
  await redis.srem(HUMAN_KEY, id);
  await redis.del(`inflight:${id}`);
  await redis.del(`confession:${id}`);

  return true;
}

async function releaseConfession(id) {
  await getRedis().del(`inflight:${id}`);
}

async function addConfession(text, author) {
  const redis = getRedis();
  const id    = generateId();

  // A silenced hand still gets a receipt, so it cannot tell. Its whisper is
  // simply never kept, and therefore never dealt to anyone.
  if (author && await redis.exists(`silenced:${author}`)) {
    return id;
  }

  await redis.set(`confession:${id}`, {
    id,
    text,
    author: author || null,
    createdAt: nowSec()
  }, { ex: TTL_SECONDS });
  await redis.sadd('confessions:index', id);
  await redis.sadd(HUMAN_KEY, id);
  return id;
}

/**
 * Counts a report against a whisper. A reader can only report a given whisper
 * once, and only a handful per day, so a single hand cannot silence another
 * by spamming the button. Five distinct readers must report before the hand
 * that wrote it goes quiet for a week.
 */
async function reportConfession(id, reporter) {
  const redis      = getRedis();
  const confession = await redis.get(`confession:${id}`);
  if (!confession) return { reports: 0, silenced: false };

  // Never let an author report their own whisper.
  if (reporter && confession.author && reporter === confession.author) {
    return { reports: 0, silenced: false, self: true };
  }

  // Per-reader daily cap: stops one reader from mass-reporting.
  if (reporter) {
    const day      = new Date().toISOString().slice(0, 10);
    const dailyKey  = `reports:daily:${reporter}:${day}`;
    const daily     = await redis.incr(dailyKey);
    await redis.expire(dailyKey, 24 * 3600);
    if (daily > REPORTS_PER_READER_PER_DAY) {
      return { reports: 0, silenced: false, rateLimited: true };
    }
  }

  // Distinct reporters only: a repeat report from the same reader is ignored.
  const reportersKey = `reporters:${id}`;
  if (reporter) {
    const added = await redis.sadd(reportersKey, reporter);
    await redis.expire(reportersKey, TTL_SECONDS);
    if (added === 0) {
      const count = await redis.scard(reportersKey);
      return { reports: count, silenced: false, duplicate: true };
    }
  } else {
    // Anonymous reader: count once per call, capped by the global rate limiter.
    const key   = `reports:${id}`;
    await redis.incr(key);
    await redis.expire(key, TTL_SECONDS);
  }

  const count = reporter
    ? await redis.scard(reportersKey)
    : await redis.get(`reports:${id}`).then(v => Number(v) || 0);

  let silenced = false;
  if (count >= REPORTS_TO_SILENCE && confession.author) {
    await redis.set(`silenced:${confession.author}`, nowSec(), { ex: SILENCE_SECONDS });
    silenced = true;
  }
  return { reports: count, silenced };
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
  reportConfession,
  countAvailable,
  runMaintenance
};
