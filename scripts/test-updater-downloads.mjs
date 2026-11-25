// Module tests of the client updater's transfers (src/main/modules/updaterCore.ts): a server that
// breaks a transfer off, goes silent or never responds must end in an error - the launcher then
// shows "Failed to download ..." with Retry - never in an endless wait, and the client's
// file must be as it was. What arrived stays as <file>.<hash8>.part and the next try continues it
// with a Range request; no part ever becomes a file with a SHA1 other than the manifest's.
// A file another program holds open is waited for when the part is moved over it (the old file
// stays whole until then), and describeFailure turns the error's code into the cause the panel
// shows. The tests with a held file run on Windows only (hold-open.mjs).
//
//   node --experimental-strip-types scripts/test-updater-downloads.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { httpGet } from '../src/main/modules/packsCore.ts';
import { LOCK_WAIT_MS, describeFailure, fetchBytes, fetchToFile, isPartName, partName, sweepParts } from '../src/main/modules/updaterCore.ts';
import { startHost } from './fake-pack-host.mjs';
import { CAN_HOLD, hold } from './hold-open.mjs';

const bytes = (n, seed) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7 + (i >> 8)) & 255;
  return b;
};
/** what the manifest says about a file with these bytes */
const expectOf = body => ({ hash: crypto.createHash('sha1').update(body).digest('hex').toUpperCase(), size: body.length });

const ROUTE = '/api/launcher/file/1.18.1/Data/patch-9.mpq';
const BODY = bytes(300_000, 1);
const EXPECT = expectOf(BODY);
// the same file in the server's next build: the same size, other bytes
const NEWER = bytes(300_000, 2);
const OLD = Buffer.from('the file of the installed client');

// The launcher gives a silent server 45 s (IDLE_MS in packsCore.ts); the tests do not wait that long.
const IDLE = 400;
const get = (url, init) => httpGet(url, { ...init, idleMs: IDLE });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-updater-'));
let clients = 0;
/**
 * a fresh host with the one file and a client folder; `installed` puts an older file in place,
 * `part` an unfinished download of BODY's build
 */
const setup = async ({ installed = false, part, ...file } = {}) => {
  const host = await startHost({ [ROUTE]: { body: BODY, ...file } });
  const dest = path.join(root, `client${++clients}`, 'Data', 'patch-9.mpq');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (installed) fs.writeFileSync(dest, OLD);
  const t = { host, url: host.url + ROUTE, dest, file: host.files[ROUTE], part: partName(dest, EXPECT.hash) };
  if (part) fs.writeFileSync(t.part, part);
  return t;
};

/** the error's message, or 'no error', and how long it took */
const failure = async promise => {
  const start = Date.now();
  try {
    await promise;
  } catch (e) {
    return { message: String(e?.message ?? e), ms: Date.now() - start };
  }
  return { message: 'no error', ms: Date.now() - start };
};
/** the error a promise ends with, whole (its code too), or undefined */
const caught = promise => promise.then(() => undefined, e => e ?? Error('rejected with nothing'));
/** what a rename of a held file returns; fetchToFile waits for these and for no other */
const LOCKED = ['EBUSY', 'EPERM', 'EACCES'];
/** a test returns this when it cannot run here */
const SKIP = Symbol('skip');
/** the held file really is held: a rename over it is refused (else the tests with it prove nothing) */
const assertHeld = dest => {
  const probe = `${dest}.probe`;
  fs.writeFileSync(probe, 'x');
  try {
    assert.throws(() => fs.renameSync(probe, dest), e => LOCKED.includes(e.code), 'the lock does not hold');
  } finally {
    fs.rmSync(probe, { force: true });
  }
};
const leftovers = t => fs.readdirSync(path.dirname(t.dest)).filter(f => f !== path.basename(t.dest)).sort();
const same = (a, b) => assert.ok(Buffer.from(a).equals(b), 'the content differs');
/** the part is there and holds the first bytes of `body`, at least one and not all; its size */
const partial = (t, body = BODY) => {
  assert.deepEqual(leftovers(t), [path.basename(t.part)]);
  const have = fs.readFileSync(t.part);
  assert.ok(have.length > 0 && have.length < body.length, `the part has ${have.length} bytes`);
  same(have, body.subarray(0, have.length));
  return have.length;
};
/**
 * what the progress bar is told. `on` only records - it runs inside the transfer's stream, where
 * a failed assertion would end the whole run; `whole` is the check afterwards.
 */
const meter = () => {
  const m = { total: 0, peak: 0, back: 0, first: undefined, on: n => {
    m.first ??= n;
    if (n < 0) m.back += n;
    m.total += n;
    m.peak = Math.max(m.peak, m.total);
  } };
  return m;
};
/** the bar never stepped back, never went past the file, and ended at its size */
const whole = (m, size = BODY.length) =>
  assert.deepEqual({ back: m.back, peak: m.peak, total: m.total }, { back: 0, peak: size, total: size });
const ranges = t => t.host.log.map(l => l.range);

const tests = {
  'a file lands whole, through its part, with its progress': async () => {
    const t = await setup();
    const m = meter();
    await fetchToFile(get, t.url, t.dest, EXPECT, m.on);
    same(fs.readFileSync(t.dest), BODY);
    whole(m);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), [null]);
    // and over a file that is there
    const u = await setup({ installed: true });
    await fetchToFile(get, u.url, u.dest, EXPECT);
    same(fs.readFileSync(u.dest), BODY);
    assert.deepEqual(leftovers(u), []);
    // an empty file is a file
    u.file.body = Buffer.alloc(0);
    await fetchToFile(get, u.url, u.dest, expectOf(u.file.body));
    assert.equal(fs.statSync(u.dest).size, 0);
    assert.deepEqual(leftovers(u), []);
    await t.host.close();
    await u.host.close();
  },

  'the connection breaks mid-file: an error, the old file stays, Retry continues the part': async () => {
    const t = await setup({ installed: true, cutAfter: 100_000 });
    const m = meter();
    const f = await failure(fetchToFile(get, t.url, t.dest, EXPECT, m.on));
    assert.notEqual(f.message, 'no error');
    assert.ok(m.total > 0 && m.total <= 100_000 && !m.back, `received ${m.total}`);
    same(fs.readFileSync(t.dest), OLD);
    const first = partial(t);

    // it breaks a second time, further on
    t.file.cutAfter = 100_000;
    assert.notEqual((await failure(fetchToFile(get, t.url, t.dest, EXPECT))).message, 'no error');
    same(fs.readFileSync(t.dest), OLD);
    const second = partial(t);
    assert.ok(second > first, `the part grew from ${first} to ${second}`);

    const n = meter();
    await fetchToFile(get, t.url, t.dest, EXPECT, n.on);
    same(fs.readFileSync(t.dest), BODY);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), [null, `bytes=${first}-`, `bytes=${second}-`]);
    // the bar starts where the part is and ends at the file's size
    assert.equal(n.first, second);
    whole(n);
    await t.host.close();
  },

  'the server goes silent mid-file: an error after the idle limit, Retry continues': async () => {
    const t = await setup({ installed: true, stallAfter: 100_000 });
    const f = await failure(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.notEqual(f.message, 'no error');
    assert.ok(f.ms >= IDLE - 50 && f.ms < IDLE + 3000, `took ${f.ms} ms`);
    same(fs.readFileSync(t.dest), OLD);
    const have = partial(t);
    await fetchToFile(get, t.url, t.dest, EXPECT);
    same(fs.readFileSync(t.dest), BODY);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), [null, `bytes=${have}-`]);
    await t.host.close();
  },

  'the server takes the request and never responds: an error after the idle limit': async () => {
    const t = await setup({ stallAfter: 0 });
    const f = await failure(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.equal(f.message, 'No data from the server');
    assert.ok(f.ms >= IDLE - 50 && f.ms < IDLE + 3000, `took ${f.ms} ms`);
    assert.ok(!fs.existsSync(t.dest));
    assert.deepEqual(leftovers(t), []);
    // the same with a part to continue: it is as it was
    const u = await setup({ part: BODY.subarray(0, 120_000), stallAfter: 0 });
    assert.equal((await failure(fetchToFile(get, u.url, u.dest, EXPECT))).message, 'No data from the server');
    assert.equal(partial(u), 120_000);
    await t.host.close();
    await u.host.close();
  },

  'no server, or one that says 404: an error, nothing written': async () => {
    const t = await setup({ installed: true });
    const f = await failure(fetchToFile(get, t.url.replace('patch-9', 'patch-7'), t.dest, EXPECT));
    assert.match(f.message, /^HTTP 404 for /);
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
    assert.match((await failure(fetchBytes(get, t.url.replace('patch-9', 'patch-7')))).message, /^HTTP 404 for /);
    await t.host.close();
    assert.notEqual((await failure(fetchToFile(get, t.url, t.dest, EXPECT))).message, 'no error');
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
  },

  'a backend without ranges responds with 200: the file starts over, counted once': async () => {
    // a new launcher against a backend that does not know Range yet
    const t = await setup({ installed: true, part: BODY.subarray(0, 120_000), ignoreRange: true });
    const m = meter();
    await fetchToFile(get, t.url, t.dest, EXPECT, m.on);
    same(fs.readFileSync(t.dest), BODY);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), ['bytes=120000-']);
    whole(m);
    // and when that transfer breaks, the new part is the start of the file again
    const u = await setup({ part: BODY.subarray(0, 120_000), ignoreRange: true, cutAfter: 50_000 });
    assert.notEqual((await failure(fetchToFile(get, u.url, u.dest, EXPECT))).message, 'no error');
    assert.ok(partial(u) <= 50_000);
    await fetchToFile(get, u.url, u.dest, EXPECT);
    same(fs.readFileSync(u.dest), BODY);
    await t.host.close();
    await u.host.close();
  },

  'a part of another build is not continued: other hash, other name': async () => {
    // the server now has NEWER; BODY's part and a 1.2.0 launcher's .part are left from before
    const t = await setup({ installed: true, part: BODY.subarray(0, 120_000), body: NEWER });
    fs.writeFileSync(`${t.dest}.part`, BODY.subarray(0, 50_000));
    // not this file's: a neighbour's part, a copy, someone else's .part
    const others = ['patch-8.mpq.0A1B2C3D.part', 'patch-9.mpq.bak', 'notes.part'];
    for (const o of others) fs.writeFileSync(path.join(path.dirname(t.dest), o), 'x');
    const m = meter();
    await fetchToFile(get, t.url, t.dest, expectOf(NEWER), m.on);
    same(fs.readFileSync(t.dest), NEWER);
    assert.deepEqual(ranges(t), [null]);
    whole(m, NEWER.length);
    assert.deepEqual(leftovers(t), [...others].sort());
    await t.host.close();
  },

  'the server swapped the file under the same manifest: never a mix, the part goes': async () => {
    // same size: only the SHA1 can tell. The part holds BODY's start, the server sends NEWER's rest.
    const t = await setup({ installed: true, part: BODY.subarray(0, 120_000), body: NEWER });
    const f = await failure(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.match(f.message, /arrived with SHA1 [0-9A-F]{40}, the manifest says /);
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), ['bytes=120000-']);
    // the next try starts at byte 0; with the old manifest the whole new file is refused as well
    const g = await failure(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.match(g.message, /arrived with SHA1 /);
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), ['bytes=120000-', null]);
    // Retry reads the manifest again, and then it is the file
    await fetchToFile(get, t.url, t.dest, expectOf(NEWER));
    same(fs.readFileSync(t.dest), NEWER);
    await t.host.close();

    // a different size: told by the response headers, before a byte is taken
    const u = await setup({ installed: true, part: BODY.subarray(0, 120_000), body: bytes(250_000, 3) });
    const h = await failure(fetchToFile(get, u.url, u.dest, EXPECT));
    assert.match(h.message, /has 250000 bytes, the manifest says 300000$/);
    same(fs.readFileSync(u.dest), OLD);
    assert.equal(partial(u), 120_000);
    // and without a part
    fs.rmSync(u.part);
    assert.match((await failure(fetchToFile(get, u.url, u.dest, EXPECT))).message, /has 250000 bytes/);
    assert.deepEqual(leftovers(u), []);
    await u.host.close();
  },

  'a part the server cannot continue (416) or continues from the wrong byte': async () => {
    // the server's file ends before the part does
    const t = await setup({ installed: true, part: BODY.subarray(0, 120_000), body: BODY.subarray(0, 100_000) });
    const f = await failure(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.match(f.message, /^HTTP 416 for /);
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
    await t.host.close();

    // a 206 that does not start where the part ends is not appended
    const u = await setup({ installed: true, part: BODY.subarray(0, 120_000) });
    const shifted = (url, init) => get(url, { ...init, headers: { Range: 'bytes=5-' } });
    const g = await failure(fetchToFile(shifted, u.url, u.dest, EXPECT));
    assert.match(g.message, /sent from the wrong byte, asked for 120000$/);
    same(fs.readFileSync(u.dest), OLD);
    assert.equal(partial(u), 120_000);
    await fetchToFile(get, u.url, u.dest, EXPECT);
    same(fs.readFileSync(u.dest), BODY);
    await u.host.close();
  },

  'a finished part needs no request; a damaged or too long one is discarded': async () => {
    // all bytes arrived, the launcher was closed before the move
    const t = await setup({ installed: true, part: BODY });
    const m = meter();
    await fetchToFile(get, t.url, t.dest, EXPECT, m.on);
    same(fs.readFileSync(t.dest), BODY);
    whole(m);
    assert.deepEqual(ranges(t), []);
    assert.deepEqual(leftovers(t), []);
    await t.host.close();

    // the right size with other bytes (a power cut can leave zeros at the end)
    const damaged = Buffer.from(BODY);
    damaged.fill(0, 200_000);
    const u = await setup({ installed: true, part: damaged });
    assert.match((await failure(fetchToFile(get, u.url, u.dest, EXPECT))).message, /arrived with SHA1 /);
    same(fs.readFileSync(u.dest), OLD);
    assert.deepEqual(leftovers(u), []);
    assert.deepEqual(ranges(u), []);
    await fetchToFile(get, u.url, u.dest, EXPECT);
    same(fs.readFileSync(u.dest), BODY);
    assert.deepEqual(ranges(u), [null]);
    await u.host.close();

    // longer than the file can be
    const v = await setup({ part: Buffer.concat([BODY, BODY]) });
    const n = meter();
    await fetchToFile(get, v.url, v.dest, EXPECT, n.on);
    same(fs.readFileSync(v.dest), BODY);
    whole(n);
    assert.deepEqual(ranges(v), [null]);
    assert.deepEqual(leftovers(v), []);
    await v.host.close();
  },

  // 2026-10-27: a new patch-S.mpq arrived whole and stayed a part, because another
  // program had the old file open at that moment.
  'the installed file is held open by another program: the move waits and lands as soon as it is free': async () => {
    if (!CAN_HOLD) return SKIP;
    // the launcher's own wait is a few seconds, not a blink and not for ever
    assert.ok(LOCK_WAIT_MS >= 5_000 && LOCK_WAIT_MS <= 30_000, `LOCK_WAIT_MS is ${LOCK_WAIT_MS}`);
    const t = await setup({ installed: true });
    const release = hold(t.dest);
    const m = meter();
    const started = Date.now();
    let freed = 0;
    try {
      assertHeld(t.dest);
      setTimeout(() => ((freed = Date.now()), release()), 1200);
      await fetchToFile(get, t.url, t.dest, EXPECT, m.on);
    } finally {
      release();
    }
    const done = Date.now();
    // not before the other program let go, and soon after: the gaps between tries grow to a second
    assert.ok(freed > 0 && done >= freed, `moved at ${done - started} ms, freed at ${freed - started} ms`);
    assert.ok(done - freed < 1500, `moved ${done - freed} ms after it was free`);
    same(fs.readFileSync(t.dest), BODY);
    whole(m);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), [null]);
    await t.host.close();
  },

  'the installed file is held past the wait: EPERM or EBUSY, the old file as it was, the whole part stays, the next call moves it without a request': async () => {
    if (!CAN_HOLD) return SKIP;
    const t = await setup({ installed: true });
    const release = hold(t.dest);
    let e;
    let ms;
    try {
      assertHeld(t.dest);
      const started = Date.now();
      e = await caught(fetchToFile(get, t.url, t.dest, EXPECT, undefined, 1500));
      ms = Date.now() - started;
    } finally {
      release();
    }
    assert.ok(LOCKED.includes(e?.code), `${e?.code}: ${e?.message}`);
    // the panel says why, and what to do
    assert.match(describeFailure(e), /another program has (it|the file) open.*click Retry \((EPERM|EBUSY|EACCES)\)$/);
    // it did try again and again, and not for ever
    assert.ok(ms >= 500 && ms < 4000, `took ${ms} ms`);
    same(fs.readFileSync(t.dest), OLD);
    // everything arrived and was checked, only the move is missing
    assert.deepEqual(leftovers(t), [path.basename(t.part)]);
    same(fs.readFileSync(t.part), BODY);
    assert.deepEqual(ranges(t), [null]);

    // Retry: no request, the same bytes are checked and moved
    const m = meter();
    await fetchToFile(get, t.url, t.dest, EXPECT, m.on);
    same(fs.readFileSync(t.dest), BODY);
    whole(m);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), [null]);
    await t.host.close();
  },

  'describeFailure: the code of the error decides what the panel says': async () => {
    const coded = code => Object.assign(Error(`${code}: what Node says`), { code });
    const held = /^another program has the file open\. Close WoW and any tool that reads the game files, then click Retry/;
    const refused = /^Windows refuses to write the file: another program has it open, or it is read-only\. Close WoW and any tool that reads the game files, then click Retry/;
    const broke = /^the connection broke off\. Retry continues where it stopped/;
    const named = {
      EBUSY: held,
      EPERM: refused,
      EACCES: refused,
      ENOSPC: /^the disk is full/,
      ECONNREFUSED: /^the update server is not responding/,
      ENOTFOUND: /^the update server's address is not found/,
      EAI_AGAIN: /^the update server's address is not found/,
      ECONNRESET: broke,
      ERR_STREAM_PREMATURE_CLOSE: broke,
      ETIMEDOUT: /^the connection timed out\. Retry continues where it stopped/,
    };
    // each says its cause and then the code in brackets, so the log's word can be looked up
    for (const [code, say] of Object.entries(named)) {
      const text = describeFailure(coded(code));
      assert.match(text, say, code);
      assert.ok(text.endsWith(` (${code})`), text);
      assert.ok(!text.includes('what Node says'), text);
    }

    // no word for it, or no code at all: what the error itself says
    assert.equal(describeFailure(coded('ENOENT')), 'ENOENT: what Node says');
    assert.equal(describeFailure(Error('HTTP 404 for http://x/y')), 'HTTP 404 for http://x/y');
    assert.equal(describeFailure(Error('No data from the server')), 'No data from the server');
    assert.equal(describeFailure(Object.assign(Error('odd'), { code: 42 })), 'odd');
    // and a throw of something that is not an error
    assert.equal(describeFailure('plain text'), 'plain text');
    assert.equal(describeFailure(undefined), 'undefined');
    assert.equal(describeFailure(null), 'null');
    assert.equal(describeFailure(42), '42');

    // the codes Node really gives for what a download meets: a connection that breaks off ...
    const t = await setup({ installed: true, cutAfter: 100_000 });
    const cut = await caught(fetchToFile(get, t.url, t.dest, EXPECT));
    assert.ok(['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(cut?.code), `${cut?.code}: ${cut?.message}`);
    assert.match(describeFailure(cut), broke);
    await t.host.close();
    // ... and a server that is not there
    const gone = await startHost({});
    const base = gone.url;
    await gone.close();
    const none = await caught(fetchToFile(get, base + ROUTE, t.dest, EXPECT));
    assert.equal(none?.code, 'ECONNREFUSED', none?.message);
    assert.match(describeFailure(none), /^the update server is not responding \(ECONNREFUSED\)$/);
    same(fs.readFileSync(t.dest), OLD);
  },

  'a manifest entry without a usable hash or size: no request, nothing written': async () => {
    const t = await setup({ installed: true });
    for (const expect of [
      { hash: '', size: BODY.length },
      { hash: EXPECT.hash.slice(0, 39), size: BODY.length },
      // the hash becomes part of a file name
      { hash: '..\\..\\..\\..\\..\\..\\..\\..\\..\\..\\..\\..\\..\\x', size: BODY.length },
      { hash: EXPECT.hash, size: -1 },
      { hash: EXPECT.hash, size: 1.5 },
      { hash: EXPECT.hash },
    ]) {
      const f = await failure(fetchToFile(get, t.url, t.dest, expect));
      assert.match(f.message, /^The manifest has no usable hash and size for /, JSON.stringify(expect));
    }
    same(fs.readFileSync(t.dest), OLD);
    assert.deepEqual(leftovers(t), []);
    assert.deepEqual(ranges(t), []);
    // a lower-case hash is the same hash
    await fetchToFile(get, t.url, t.dest, { ...EXPECT, hash: EXPECT.hash.toLowerCase() });
    same(fs.readFileSync(t.dest), BODY);
    await t.host.close();
  },

  'the sweep removes the parts nothing continues, and only parts': async () => {
    const dir = path.join(root, `client${++clients}`, 'Data');
    fs.mkdirSync(dir, { recursive: true });
    const wanted = partName('patch-9.mpq', EXPECT.hash);
    const stale = [
      // the same file in an older build
      partName('patch-9.mpq', expectOf(NEWER).hash),
      // a file that left the manifest, and one that arrived another way
      'patch-4.mpq.0A1B2C3D.part',
      'dbc.MPQ.ffffffff.part',
    ];
    const kept = [
      wanted,
      'patch-9.mpq',
      'patch-A.mpq',
      // not of this naming: a 1.2.0 launcher's part (replaced when the file is fetched), a
      // browser's download, a player's file
      'patch-9.mpq.part',
      'AbCd1234.part',
      'notes.part',
      'patch-9.mpq.0A1B2C3.part',
      'patch-9.mpq.0A1B2C3G.part',
    ];
    for (const f of [...stale, ...kept]) fs.writeFileSync(path.join(dir, f), 'x');
    // a folder is never a part
    fs.mkdirSync(path.join(dir, 'folder.0A1B2C3D.part'));
    assert.ok(stale.every(isPartName) && isPartName(wanted));
    assert.ok(!kept.slice(1).some(isPartName));

    // the manifest's names decide, in whatever case the disk has them
    const removed = await sweepParts(dir, [wanted.toLowerCase()]);
    assert.deepEqual(removed.sort(), [...stale].sort());
    assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, 'folder.0A1B2C3D.part'].sort());
    // nothing to continue: the last part goes too
    assert.deepEqual(await sweepParts(dir, []), [wanted]);
    assert.deepEqual(await sweepParts(dir, []), []);
    assert.deepEqual(await sweepParts(path.join(dir, 'missing'), []), []);
  },

  'into memory: whole, broken off, silent': async () => {
    const t = await setup();
    const data = await fetchBytes(get, t.url);
    assert.ok(data instanceof ArrayBuffer);
    same(data, BODY);
    t.file.cutAfter = 100_000;
    assert.notEqual((await failure(fetchBytes(get, t.url))).message, 'no error');
    t.file.stallAfter = 100_000;
    const f = await failure(fetchBytes(get, t.url));
    assert.notEqual(f.message, 'no error');
    assert.ok(f.ms >= IDLE - 50 && f.ms < IDLE + 3000, `took ${f.ms} ms`);
    t.file.stallAfter = 0;
    assert.equal((await failure(fetchBytes(get, t.url))).message, 'No data from the server');
    same(await fetchBytes(get, t.url), BODY);
    // an empty file is a file
    t.file.body = Buffer.alloc(0);
    assert.equal((await fetchBytes(get, t.url)).byteLength, 0);
    await t.host.close();
  },

  'a limit for the whole request ends a transfer that still trickles': async () => {
    // the check behind Play: 5 s for the manifest, however slowly it comes
    const t = await setup({ bps: 100_000 });
    const f = await failure(fetchBytes(get, t.url, AbortSignal.timeout(600)));
    assert.notEqual(f.message, 'no error');
    assert.ok(f.ms >= 550 && f.ms < 2500, `took ${f.ms} ms`);
    // and before the response
    t.file.stallAfter = 0;
    const g = await failure(fetchBytes(httpGet, t.url, AbortSignal.timeout(300)));
    assert.notEqual(g.message, 'no error');
    assert.ok(g.ms >= 250 && g.ms < 2500, `took ${g.ms} ms`);
    await t.host.close();
  },
};

let failed = 0;
let skipped = 0;
for (const [name, run] of Object.entries(tests)) {
  try {
    // a transfer that never ends must fail the test, not hang the run
    let timer;
    const result = await Promise.race([run(), new Promise((_, no) => (timer = setTimeout(() => no(Error('timed out after 20 s')), 20_000)))]);
    clearTimeout(timer);
    if (result === SKIP) skipped++;
    console.log(`${result === SKIP ? 'skip' : 'ok  '}  ${name}${result === SKIP ? ' (needs Windows)' : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n      ')}`);
  }
}
fs.rmSync(root, { recursive: true, force: true });
const note = skipped ? ` (${skipped} skipped: they need Windows)` : '';
console.log(failed ? `\n${failed} of ${Object.keys(tests).length} FAILED` : `\nall ${Object.keys(tests).length - skipped} passed${note}`);
process.exit(failed ? 1 : 0);
