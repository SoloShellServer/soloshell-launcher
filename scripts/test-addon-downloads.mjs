// Module tests of what the launcher fetches outside the client updater: a server that breaks a
// transfer off, goes silent or never responds must end in an error - the Addons tab then shows
// "Install failed: ...", the News tab "Try again" - never in an endless wait.
//
//   - src/main/modules/addonsCore.ts: the catalog, a collection addon's file list and its files
//   - node-fetch's `timeout`, which the remaining calls rely on (news.json, downloads.json, the
//     .toc and the preview page of a git host): node-fetch 3 no longer has it, so an upgrade
//     would bring the endless wait back without a word
//   - no node-fetch call in src/main without that `timeout`
//
//   node --experimental-strip-types scripts/test-addon-downloads.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import fetch from 'node-fetch';

import { httpGet } from '../src/main/modules/packsCore.ts';
import { collectionUrl, getJson, stageFiles } from '../src/main/modules/addonsCore.ts';
import { startHost } from './fake-pack-host.mjs';

const bytes = (n, seed) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7 + (i >> 8)) & 255;
  return b;
};
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex').toUpperCase();

// a sub-folder and names with a space: the path goes into the address piece by piece
const FILES = {
  'Demo.toc': Buffer.from('## Interface: 11200\n## Title: Demo\nDemo.lua\n'),
  'Demo.lua': bytes(300_000, 1),
  'libs/Ace 2/core.lua': bytes(50_000, 2),
  'art/Big Map.tga': bytes(200_000, 3),
};
const API = '/api/launcher';
const route = rel => `${API}/addon/Demo/${rel}`;

// The launcher gives a silent server 15 s for a list and 45 s for a file; the tests do not wait that long.
const IDLE = 400;
const get = (url, init) => httpGet(url, { ...init, idleMs: IDLE });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-addons-'));
let runs = 0;
/** a fresh host with the addon and a staging folder; `faults` misbehaves per file, e.g. { 'Demo.lua': { cutAfter: 1000 } } */
const setup = async (faults = {}, files = FILES) => {
  const manifest = Object.entries(files).map(([p, body]) => ({ path: p, hash: sha1(body), size: body.length }));
  const served = { [route('manifest.json')]: { body: Buffer.from(JSON.stringify(manifest)), ...faults['manifest.json'] } };
  for (const [p, body] of Object.entries(files)) served[route(p)] = { body, ...faults[p] };
  const host = await startHost(served);
  const server = host.url + API;
  return {
    host,
    server,
    manifest,
    list: `${server}/addon/Demo/manifest.json`,
    staging: path.join(root, `run${++runs}`, '.Demo.soloshell-new'),
    urlOf: rel => collectionUrl(server, 'Demo', rel),
    file: rel => host.files[route(rel)],
  };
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
const inTime = (f, limit = IDLE) => assert.ok(f.ms >= limit - 50 && f.ms < limit + 3000, `took ${f.ms} ms`);
/** the files in the staging folder, as the manifest names them */
const staged = t =>
  !fs.existsSync(t.staging)
    ? []
    : fs
        .readdirSync(t.staging, { recursive: true })
        .filter(rel => fs.statSync(path.join(t.staging, rel)).isFile())
        .map(rel => rel.replaceAll('\\', '/'))
        .sort();
const whole = (t, files = FILES) => {
  assert.deepEqual(staged(t), Object.keys(files).sort());
  for (const [rel, body] of Object.entries(files))
    assert.ok(fs.readFileSync(path.join(t.staging, ...rel.split('/'))).equals(body), `${rel} differs`);
};

const tests = {
  'a list arrives; a server that does not have it says so, and that is not an error': async () => {
    const t = await setup();
    const idle = [];
    const spy = (url, init) => (idle.push(init?.idleMs), get(url, init));
    assert.deepEqual(await getJson(spy, t.list), { ok: true, status: 200, json: t.manifest });
    // catalog.json on a server from before the collection: addons.ts then asks for addons.json
    assert.deepEqual(await getJson(spy, `${t.server}/catalog.json`), { ok: false, status: 404, json: undefined });
    // a list gets less patience than a file (httpGet's own 45 s)
    assert.deepEqual(idle, [15_000, 15_000]);
    await t.host.close();
  },

  'a list that breaks off, goes silent or is never answered: an error, in time': async () => {
    const t = await setup();
    t.file('manifest.json').cutAfter = 100;
    assert.equal((await failure(getJson(get, t.list))).message, 'The connection broke off');
    // once the response has begun, node reports the idle limit like a dropped connection
    t.file('manifest.json').stallAfter = 100;
    let f = await failure(getJson(get, t.list));
    assert.equal(f.message, 'The connection broke off');
    inTime(f);
    t.file('manifest.json').stallAfter = 0;
    f = await failure(getJson(get, t.list));
    assert.equal(f.message, 'No data from the server');
    inTime(f);
    // a response that is not a list (a proxy's error page with 200)
    t.file('manifest.json').body = Buffer.from('<html>502</html>');
    assert.match((await failure(getJson(get, t.list))).message, /JSON/);
    await t.host.close();
    // and nobody there at all
    assert.notEqual((await failure(getJson(get, t.list))).message, 'no error');
  },

  "an addon's files land in the staging folder, each one checked": async () => {
    const t = await setup();
    const idle = [];
    const spy = (url, init) => (idle.push(init?.idleMs), get(url, init));
    let reported = 0;
    await stageFiles(spy, t.urlOf, t.manifest, t.staging, () => reported++);
    whole(t);
    assert.equal(reported, t.manifest.length);
    assert.deepEqual(idle, t.manifest.map(() => undefined));
    assert.deepEqual(
      t.host.log.map(l => l.path).sort(),
      ['Demo.lua', 'Demo.toc', 'art/Big%20Map.tga', 'libs/Ace%202/core.lua'].map(route).sort()
    );
    // an addon without files is an addon
    await stageFiles(get, t.urlOf, [], t.staging);
    await t.host.close();
  },

  'the connection breaks mid-file: an error, the file is not kept, a second try works': async () => {
    const t = await setup({ 'Demo.lua': { cutAfter: 100_000 } });
    const f = await failure(stageFiles(get, t.urlOf, t.manifest, t.staging));
    assert.equal(f.message, 'The connection broke off');
    assert.ok(!staged(t).includes('Demo.lua'), 'a broken file was written');
    fs.rmSync(t.staging, { recursive: true, force: true });
    await stageFiles(get, t.urlOf, t.manifest, t.staging);
    whole(t);
    await t.host.close();
  },

  'the server goes silent mid-file: an error after the idle limit': async () => {
    const t = await setup({ 'art/Big Map.tga': { stallAfter: 100_000 } });
    const f = await failure(stageFiles(get, t.urlOf, t.manifest, t.staging));
    assert.equal(f.message, 'The connection broke off');
    inTime(f);
    assert.ok(!staged(t).includes('art/Big Map.tga'), 'a broken file was written');
    await t.host.close();
  },

  'the server takes the request for a file and never responds: an error after the idle limit': async () => {
    const t = await setup({ 'Demo.toc': { stallAfter: 0 } });
    const f = await failure(stageFiles(get, t.urlOf, t.manifest, t.staging));
    assert.equal(f.message, 'No data from the server');
    inTime(f);
    await t.host.close();
  },

  'a damaged or a missing file: an error that names it': async () => {
    const t = await setup();
    const damaged = t.manifest.map(f => (f.path === 'Demo.toc' ? { ...f, hash: '0'.repeat(40) } : f));
    let f = await failure(stageFiles(get, t.urlOf, damaged, t.staging));
    assert.equal(f.message, `Demo.toc arrived damaged (SHA-1 ${sha1(FILES['Demo.toc'])}, expected ${'0'.repeat(40)})`);
    assert.ok(!staged(t).includes('Demo.toc'), 'a damaged file was written');
    f = await failure(stageFiles(get, t.urlOf, [...t.manifest, { path: 'gone.lua', hash: sha1(Buffer.alloc(0)), size: 0 }], t.staging));
    assert.equal(f.message, 'HTTP 404 for gone.lua');
    await t.host.close();
  },

  'after a failure no new file starts, and the running ones finish first': async () => {
    // 40 files that take 400 ms each, six at a time; the first one is not on the server
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${String(i).padStart(2, '0')}.lua`, bytes(20_000, i)]));
    const t = await setup(Object.fromEntries(Object.keys(files).map(p => [p, { bps: 50_000 }])), files);
    delete t.host.files[route('f00.lua')];
    const f = await failure(stageFiles(get, t.urlOf, t.manifest, t.staging));
    assert.equal(f.message, 'HTTP 404 for f00.lua');
    assert.equal(t.host.log.length, 6);
    assert.deepEqual(staged(t), ['f01.lua', 'f02.lua', 'f03.lua', 'f04.lua', 'f05.lua']);
    await t.host.close();
  },

  "node-fetch's timeout ends a request that is never answered, goes silent or breaks off": async () => {
    const LIMIT = 400;
    const t = await setup();
    const read = { json: r => r.json(), text: r => r.text() };
    assert.deepEqual(await fetch(t.list, { timeout: LIMIT }).then(read.json), t.manifest);
    for (const fault of [{ stallAfter: 0 }, { stallAfter: 100 }, { cutAfter: 100 }])
      for (const [how, body] of Object.entries(read)) {
        Object.assign(t.file('manifest.json'), fault);
        const f = await failure(fetch(t.list, { timeout: LIMIT }).then(body));
        assert.match(f.message, /timeout/i, `${JSON.stringify(fault)} read as ${how}: ${f.message}`);
        inTime(f, LIMIT);
      }
    assert.deepEqual(await fetch(t.list, { timeout: LIMIT }).then(read.json), t.manifest);
    await t.host.close();
  },

  'no node-fetch call in src/main is without a timeout': async () => {
    const main = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main');
    const sources = fs
      .readdirSync(main, { recursive: true })
      .filter(rel => rel.endsWith('.ts'))
      .map(rel => ({ rel: rel.replaceAll('\\', '/'), src: fs.readFileSync(path.join(main, rel), 'utf8') }))
      .filter(f => /from 'node-fetch'/.test(f.src));
    const calls = [];
    for (const { rel, src } of sources)
      // `fetch(` itself, not git.fetch( or fetchCatalog(
      for (const m of src.matchAll(/(?<![\w.#])fetch\(/g)) {
        let end = m.index + m[0].length - 1;
        for (let depth = 0; end < src.length; end++) {
          if (src[end] === '(') depth++;
          else if (src[end] === ')' && !--depth) break;
        }
        calls.push({ at: `${rel}:${src.slice(0, m.index).split('\n').length}`, limited: /\btimeout\s*:/.test(src.slice(m.index, end + 1)) });
      }
    // every file that imports it calls it: otherwise this test reads the sources wrongly
    for (const { rel } of sources) assert.ok(calls.some(c => c.at.startsWith(`${rel}:`)), `no fetch( found in ${rel}`);
    assert.deepEqual(calls.filter(c => !c.limited).map(c => c.at), []);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try {
    // a transfer that never ends must fail the test, not hang the run
    let timer;
    await Promise.race([run(), new Promise((_, no) => (timer = setTimeout(() => no(Error('timed out after 20 s')), 20_000)))]);
    clearTimeout(timer);
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n      ')}`);
  }
}
fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${Object.keys(tests).length} FAILED` : `\nall ${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
