const fs = require('fs');

const lines = fs.readFileSync('repo/seeds.txt', 'utf8')
  .split(/\r?\n/).map(s => s.trim()).filter(Boolean);

console.log('seeds:', lines.length, '| longest:', Math.max(...lines.map(l => l.length)));
if (lines.length !== 200) throw new Error('expected 200 seeds');
const dupes = lines.filter((l, i) => lines.indexOf(l) !== i);
if (dupes.length) throw new Error('duplicate: ' + dupes[0]);
if (lines.some(l => l.length > 280)) throw new Error('over 280 chars');

// ── server pool ───────────────────────────────────────────────────────────────
let db = fs.readFileSync('repo/db.js', 'utf8');
const jsArray = 'const SEEDS = [\n' + lines.map(l => '  ' + JSON.stringify(l)).join(',\n') + '\n];';
const before = db;
db = db.replace(/const SEEDS = \[[\s\S]*?\n\];/, jsArray);
if (db === before) throw new Error('SEEDS block not replaced in db.js');
db = db.replace(/const MIN_POOL\s*=\s*\d+;/, 'const MIN_POOL    = 60;');
fs.writeFileSync('repo/db.js', db);

// ── offline pool in the app ───────────────────────────────────────────────────
const ktLines = lines.map(l => '            ' + JSON.stringify(l).replace(/\$/g, '\\$')).join(',\n');
const kt = `package com.martadrian.confession.data

/**
 * The same permanent whispers the booth keeps server-side. They keep the ring
 * full when the API cannot be reached (no network, backend asleep).
 *
 * Generated from repo/seeds.txt — edit that file, not this list.
 */
class SeedPool {
    private val queue = ArrayDeque<String>()
    private var issued = 0

    @Synchronized
    fun next(): Confession {
        if (queue.isEmpty()) queue.addAll(SEEDS.shuffled())
        issued += 1
        return Confession(id = "local-$issued", text = queue.removeFirst())
    }

    /**
     * The whisper of the day: the same one for everyone, chosen by the date, so
     * the booth always has a card to deal even when nothing else is left.
     */
    fun daily(): Confession {
        val day = java.time.LocalDate.now().toEpochDay()
        val index = Math.floorMod(day, SEEDS.size.toLong()).toInt()
        return Confession(id = "daily-$day", text = SEEDS[index])
    }

    private companion object {
        val SEEDS = listOf(
${ktLines}
        )
    }
}
`;
fs.writeFileSync('android/app/src/main/java/com/martadrian/confession/data/SeedPool.kt', kt);
console.log('db.js and SeedPool.kt regenerated');
