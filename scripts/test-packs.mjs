// Module tests of the Mods tab's packs (src/main/modules/packsCore.ts):
// throwaway client folders, small files, a local stand-in for the author's storage.
//
//   node --experimental-strip-types scripts/test-packs.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';

import {
  DXVK,
  DXVK_2,
  DXVK_VERSIONS,
  HELPER_DLL,
  PackError,
  createSpeedMeter,
  disableMod,
  dxvkVersion,
  enableMod,
  fetchMod,
  guardMod,
  inspectMod,
  modPaths,
  tarMember,
  disablePack,
  enablePack,
  fetchPack,
  guardPack,
  inspectPack,
  packPaths,
  parsePackList,
  removePack,
  resolveChoice,
} from '../src/main/modules/packsCore.ts';
import { formatBytes, formatSpeed } from '../src/common/format.ts';
import { startHost } from './fake-pack-host.mjs';

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const bytes = (n, seed) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7 + (i >> 8)) & 255;
  return b;
};

const BODY = { 'patch-A.mpq': bytes(300_000, 1), 'patch-B.mpq': bytes(70_000, 2), 'patch-T.mpq': bytes(9_000, 3) };
const DLL = bytes(4_096, 9);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-packs-'));
let clients = 0;
/** a fresh host, pack list and empty client folder */
const setup = async () => {
  const files = { '/VanillaHelpers.dll': { body: DLL } };
  for (const [name, body] of Object.entries(BODY)) files[`/p/${name}`] = { body, etag: `tag-${name}` };
  const host = await startHost(files);
  const def = {
    id: 'hd',
    title: 'HD graphics',
    notes: '',
    credit: { name: 'x', url: 'https://example.org/' },
    conflicts: ['patch-U.mpq'],
    files: Object.entries(BODY).map(([name, body]) => ({
      name,
      url: `${host.url}/p/${name}`,
      size: body.length,
      sha256: sha(body),
      etag: `tag-${name}`,
    })),
  };
  const helper = { ...HELPER_DLL, url: `${host.url}/VanillaHelpers.dll`, size: DLL.length, sha256: sha(DLL) };
  const dir = path.join(root, `client${++clients}`);
  fs.mkdirSync(path.join(dir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'WoW.exe'), 'x');
  const cache = {};
  const p = packPaths(dir, 'hd');
  const get = (signal, extra = {}) => fetchPack(def, dir, cache, { helper, signal, ...extra });
  const look = () => inspectPack(def, dir, cache, helper);
  const requests = name => host.log.filter(r => r.path === `/p/${name}`);
  return { host, def, helper, dir, cache, p, get, look, requests };
};

// A pack in parts. The key is the file's name in the store; two of them
// are a second choice for a place in Data another file has too (patch-T.mpq, patch-L.mpq).
const PARTS = {
  'patch-A.mpq': bytes(50_000, 21),
  'patch-B.mpq': bytes(40_000, 22),
  'patch-D.mpq': bytes(30_000, 23),
  'patch-T.mpq': bytes(20_000, 24),
  'patch-T.ultra.mpq': bytes(21_000, 25),
  'patch-U.mpq': bytes(60_000, 26),
  'patch-L.mpq': bytes(5_000, 27),
  'patch-L.less.mpq': bytes(6_000, 28),
  'patch-N.mpq': bytes(1_000, 29),
};
const partsList = url => {
  const file = (store, module, option) => ({
    name: store.replace(/^(patch-[A-Z])\..*$/, '$1.mpq'),
    ...(store.split('.').length > 2 ? { store } : {}),
    url: `${url}/m/${store}`,
    size: PARTS[store].length,
    sha256: sha(PARTS[store]),
    etag: `tag-${store}`,
    module,
    ...(option ? { option } : {}),
  });
  return {
    id: 'hd',
    title: 'HD graphics',
    notes: '',
    credit: { name: 'x', url: 'https://example.org/' },
    conflicts: [],
    modules: [
      { id: 'characters', title: 'Characters' },
      { id: 'world', title: 'World' },
      {
        id: 'textures',
        title: 'Textures',
        requires: ['characters'],
        options: [{ id: 'standard', title: 'Standard' }, { id: 'ultra', title: 'Ultra' }],
        default: 'standard',
      },
      {
        id: 'body',
        title: 'Body',
        requires: ['characters'],
        options: [{ id: 'regular', title: 'Regular' }, { id: 'less', title: 'Less' }],
        default: 'off',
      },
      { id: 'nights', title: 'Nights', default: 'off' },
    ],
    files: [
      file('patch-A.mpq', 'characters'),
      file('patch-B.mpq', 'world'),
      file('patch-D.mpq', 'world'),
      file('patch-T.mpq', 'textures', 'standard'),
      file('patch-T.ultra.mpq', 'textures', 'ultra'),
      file('patch-U.mpq', 'textures', 'ultra'),
      file('patch-L.mpq', 'body', 'regular'),
      file('patch-L.less.mpq', 'body', 'less'),
      file('patch-N.mpq', 'nights'),
    ],
  };
};
/** setup() with the pack in parts; `choice` is what the helpers below work with */
const setupParts = async () => {
  const t = await setup();
  for (const [store, body] of Object.entries(PARTS)) t.host.files[`/m/${store}`] = { body, etag: `tag-${store}` };
  const list = partsList(t.host.url);
  const def = parsePackList({ packs: [list] }, { allowLoopback: true }).packs[0];
  assert.ok(def, 'the list is accepted');
  const data = () => fs.readdirSync(t.p.data).filter(n => /^patch-[A-Z]\.mpq$/.test(n)).sort();
  const store = () => (fs.existsSync(t.p.store) ? fs.readdirSync(t.p.store).filter(n => n.endsWith('.mpq')).sort() : []);
  const inData = name => sha(fs.readFileSync(path.join(t.p.data, name)));
  const is = store => sha(PARTS[store]);
  const get = choice => fetchPack(def, t.dir, t.cache, { helper: t.helper, choice });
  const look = choice => inspectPack(def, t.dir, t.cache, t.helper, choice);
  const on = choice => enablePack(def, t.dir, t.cache, t.helper, choice);
  const guard = (wish, choice) => guardPack(def, t.dir, t.cache, wish, t.helper, choice);
  return { ...t, list, def, data, store, inData, is, get, look, on, guard };
};

const code = async promise => {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof PackError, `not a PackError: ${e?.stack ?? e}`);
    return e.code;
  }
  return 'no error';
};
const inData = (t, name) => fs.existsSync(path.join(t.p.data, name));
const inStore = (t, name) => fs.existsSync(path.join(t.p.store, name));
const names = Object.keys(BODY);

// a .tar.gz as release archives are: plain ustar headers, 512-byte blocks
const tarGz = entries => {
  const blocks = [];
  for (const [name, body] of entries) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, 'utf8');
    h.write('0000644', 100);
    h.write(body.length.toString(8).padStart(11, '0'), 124);
    h.write('00000000000', 136);
    h.write('        ', 148);
    h[156] = 0x30;
    h.write('ustar', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0'), 148);
    h[154] = 0;
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
};

const tests = {
  'the speed of a download, and how it is written': async () => {
    const m = createSpeedMeter(5000);
    assert.equal(m.rate(), undefined, 'nothing measured yet');
    m.add(0, 1_000_000);
    m.add(500, 1_600_000);
    assert.equal(m.rate(), undefined, 'less than a second says nothing');
    m.add(1000, 2_200_000);
    assert.equal(m.rate(), 1_200_000);
    // only the last five seconds count: a fast start does not stay in the figure
    for (let t = 2000; t <= 12_000; t += 1000) m.add(t, 2_200_000 + (t - 1000) * 100);
    assert.equal(Math.round(m.rate()), 100_000);
    // no data: the same byte count again lets it fall to nothing
    for (let t = 13_000; t <= 19_000; t += 1000) m.add(t, 3_300_000);
    assert.equal(m.rate(), 0);
    // a file started over (fewer bytes than before) starts the measuring anew
    m.add(20_000, 500_000);
    assert.equal(m.rate(), undefined);
    m.add(21_000, 3_500_000);
    assert.equal(m.rate(), 3_000_000);
    m.reset();
    assert.equal(m.rate(), undefined);

    assert.equal(formatSpeed(0), '0 KB/s');
    assert.equal(formatSpeed(-5), '0 KB/s');
    assert.equal(formatSpeed(600_000), '600 KB/s');
    assert.equal(formatSpeed(999_400), '999 KB/s');
    assert.equal(formatSpeed(999_600), '1.0 MB/s', 'never "1000 KB/s"');
    assert.equal(formatSpeed(1_000_000), '1.0 MB/s');
    assert.equal(formatSpeed(12_440_000), '12.4 MB/s');
    assert.equal(formatSpeed(99_960_000), '100 MB/s', 'never "100.0 MB/s"');
    assert.equal(formatSpeed(412_300_000), '412 MB/s');
    // the update panel's sizes (formatBytes): binary steps, two decimals, as before 1.3.0
    assert.equal(formatBytes(0), '0.00 B');
    assert.equal(formatBytes(512), '512.00 B');
    assert.equal(formatBytes(1023), '1023.00 B');
    assert.equal(formatBytes(1024), '1.00 KB');
    assert.equal(formatBytes(1536), '1.50 KB');
    assert.equal(formatBytes(1024 ** 2 - 1), '1024.00 KB');
    assert.equal(formatBytes(10_007_000_000), '9.32 GB');
    assert.equal(formatBytes(5 * 1024 ** 4), '5.00 TB');
  },

  'the list: only archive names from allowed hosts': async () => {
    const t = await setup();
    const ok = { packs: [t.def] };
    assert.equal(parsePackList(ok, { allowLoopback: true }).packs.length, 1);
    // this computer is not a source in a public build
    assert.equal(parsePackList(ok).packs.length, 0);
    const real = JSON.parse(JSON.stringify(ok).replaceAll(t.host.url, 'https://pub-0f05631d243e4046993fc02ca7be9542.r2.dev'));
    assert.equal(parsePackList(real).packs.length, 1);
    const broken = change => {
      const j = JSON.parse(JSON.stringify(real));
      change(j.packs[0]);
      return parsePackList(j).packs.length;
    };
    assert.equal(broken(d => (d.files[0].url = 'https://evil.example/patch-A.mpq')), 0, 'foreign host');
    assert.equal(broken(d => (d.files[0].url = 'http://pub-0f05631d243e4046993fc02ca7be9542.r2.dev/patch-A.mpq')), 0, 'http');
    assert.equal(broken(d => (d.files[0].name = '..\\..\\WoW.exe')), 0, 'path in the name');
    assert.equal(broken(d => (d.files[0].name = 'VanillaHelpers.dll')), 0, 'a DLL');
    assert.equal(broken(d => (d.files[0].name = 'patch-9.mpq')), 0, "the client's own patch");
    assert.equal(broken(d => (d.files[1].name = 'patch-A.mpq')), 0, 'a name twice');
    assert.equal(broken(d => (d.conflicts = ['patch-A.mpq'])), 0, 'its own conflict');
    assert.equal(broken(d => (d.files[0].sha256 = 'abc')), 0, 'no checksum');
    assert.equal(broken(d => (d.id = '../x')), 0, 'path in the id');
    assert.equal(parsePackList({ packs: 'x' }).packs.length, 0);
    assert.equal(parsePackList(null).packs.length, 0);

    // a file of the launcher's own server (our HD loading screens), named relative to its API
    const own = 'https://soloshell.st/api/launcher';
    const mine = path => {
      const j = JSON.parse(JSON.stringify(real));
      j.packs[0].files[0].url = path;
      return j;
    };
    assert.equal(parsePackList(mine('pack/hd/patch-A.mpq')).packs.length, 0, 'relative without ownServer');
    const r = parsePackList(mine('pack/hd/patch-A.mpq'), { ownServer: own });
    assert.equal(r.packs.length, 1);
    assert.equal(r.packs[0].files[0].url, `${own}/pack/hd/patch-A.mpq`, 'resolved against the API');
    assert.equal(r.packs[0].files[1].url, real.packs[0].files[1].url, 'the others unchanged');
    assert.equal(parsePackList({ packs: r.packs }, { ownServer: own }).packs.length, 1, 'the saved list again');
    assert.equal(parsePackList({ packs: r.packs }).packs.length, 0, 'whole ownServer URL without ownServer');
    for (const bad of [
      '../hd/patch-A.mpq',
      'pack/../../patch-A.mpq',
      'pack/hd/..',
      '/pack/hd/patch-A.mpq',
      '//evil.example/patch-A.mpq',
      'pack\\hd\\patch-A.mpq',
      'pack/hd/patch-A.mpq?x=1',
      'https://soloshell.st/api/launcherx/pack/hd/patch-A.mpq',
      'https://soloshell.st/api/launcher/../file/patch-A.mpq',
      'http://soloshell.st/api/launcher/pack/hd/patch-A.mpq',
    ])
      assert.equal(parsePackList(mine(bad), { ownServer: own }).packs.length, 0, bad);
    await t.host.close();
  },

  'fetch: everything lands in the store, checked, nothing is switched on': async () => {
    const t = await setup();
    const seen = [];
    await t.get(undefined, { onProgress: p => seen.push(p) });
    const s = await t.look();
    assert.equal(s.complete, true);
    assert.equal(s.active, 0);
    assert.equal(s.on, false);
    for (const n of names) assert.ok(inStore(t, n) && !inData(t, n), n);
    assert.ok(inStore(t, 'VanillaHelpers.dll'));
    assert.ok(!fs.existsSync(t.p.dll) && !fs.existsSync(t.p.dllsTxt));
    assert.deepEqual(fs.readdirSync(t.p.store).filter(f => f.endsWith('.part')), []);
    assert.equal(seen.at(-1).done, seen.at(-1).total);
    // a second call fetches nothing
    const before = t.host.log.length;
    await t.get();
    assert.equal(t.host.log.length, before);
    await t.host.close();
  },

  'a broken transfer is continued, not started over': async () => {
    const t = await setup();
    t.host.files['/p/patch-A.mpq'].cutAfter = 100_000;
    assert.equal(await code(t.get()), 'network');
    const part = path.join(t.p.store, 'patch-A.mpq.part');
    const had = fs.statSync(part).size;
    assert.ok(had > 0 && had <= 100_000, `part has ${had}`);
    assert.equal((await t.look()).files[0].partial, had);
    await t.get();
    assert.equal(t.requests('patch-A.mpq').at(-1).range, `bytes=${had}-`);
    assert.equal(sha(fs.readFileSync(path.join(t.p.store, 'patch-A.mpq'))), t.def.files[0].sha256);
    assert.equal((await t.look()).complete, true);
    await t.host.close();
  },

  'pause: an aborted download keeps its part and continues': async () => {
    const t = await setup();
    t.host.files['/p/patch-A.mpq'].bps = 400_000;
    const stop = new AbortController();
    // late enough that earlier pieces are on the disk: the piece in flight may be lost
    const run = t.get(stop.signal, { onProgress: p => p.name === 'patch-A.mpq' && p.done > 120_000 && stop.abort() });
    assert.equal(await code(run), 'aborted');
    const had = fs.statSync(path.join(t.p.store, 'patch-A.mpq.part')).size;
    assert.ok(had > 0 && had < BODY['patch-A.mpq'].length, `part has ${had}`);
    delete t.host.files['/p/patch-A.mpq'].bps;
    await t.get();
    assert.equal((await t.look()).complete, true);
    await t.host.close();
  },

  'a host that ignores Range: started over, still right': async () => {
    const t = await setup();
    t.host.files['/p/patch-A.mpq'].cutAfter = 50_000;
    assert.equal(await code(t.get()), 'network');
    t.host.files['/p/patch-A.mpq'].ignoreRange = true;
    const seen = [];
    await t.get(undefined, { onProgress: p => seen.push(p.done) });
    assert.equal((await t.look()).complete, true);
    assert.ok(Math.max(...seen) <= seen.at(-1), 'progress never passes the total');
    await t.host.close();
  },

  'wrong content with the pinned ETag: discarded, never placed': async () => {
    const t = await setup();
    t.host.files['/p/patch-B.mpq'].body = bytes(70_000, 99);
    assert.equal(await code(t.get()), 'corrupt');
    assert.ok(!inStore(t, 'patch-B.mpq') && !inStore(t, 'patch-B.mpq.part') && !inData(t, 'patch-B.mpq'));
    assert.equal((await t.look()).complete, false);
    await assert.rejects(enablePack(t.def, t.dir, t.cache, t.helper), e => e.code === 'incomplete');
    await t.host.close();
  },

  'the author replaced a file: held back before a byte is fetched': async () => {
    const t = await setup();
    t.host.files['/p/patch-B.mpq'].etag = 'new-version';
    assert.equal(await code(t.get()), 'changed');
    assert.ok(!inStore(t, 'patch-B.mpq.part') && !inStore(t, 'patch-B.mpq'));
    // the same ETag but a different length is a replaced file too
    const u = await setup();
    u.host.files['/p/patch-B.mpq'].body = bytes(70_001, 2);
    assert.equal(await code(u.get()), 'changed');
    assert.ok(!inStore(u, 'patch-B.mpq.part'));
    await t.host.close();
    await u.host.close();
  },

  'an installed pack survives a replaced file upstream': async () => {
    const t = await setup();
    await t.get();
    await enablePack(t.def, t.dir, t.cache, t.helper);
    t.host.files['/p/patch-A.mpq'].etag = 'new-version';
    const before = t.host.log.length;
    await t.get();
    assert.equal(t.host.log.length, before, 'nothing asked of the host');
    assert.equal((await t.look()).on, true);
    await t.host.close();
  },

  'not enough disk space: refused before any request': async () => {
    const t = await setup();
    assert.equal(await code(t.get(undefined, { freeBytes: 1000 })), 'space');
    assert.equal(t.host.log.length, 0);
    await t.host.close();
  },

  'on and off: archives, DLL and dlls.txt': async () => {
    const t = await setup();
    await t.get();
    await enablePack(t.def, t.dir, t.cache, t.helper);
    let s = await t.look();
    assert.equal(s.on, true);
    assert.equal(s.unsafe, false);
    for (const n of names) assert.ok(inData(t, n) && !inStore(t, n), n);
    assert.equal(sha(fs.readFileSync(t.p.dll)), t.helper.sha256);
    assert.equal(fs.readFileSync(t.p.dllsTxt, 'utf8'), 'VanillaHelpers.dll\r\n');

    await disablePack(t.def, t.dir, t.helper);
    s = await t.look();
    assert.equal(s.on, false);
    assert.equal(s.active, 0);
    assert.equal(s.complete, true, 'still verified after the move, no second checksum run');
    for (const n of names) assert.ok(!inData(t, n) && inStore(t, n), n);
    assert.ok(!fs.existsSync(t.p.dll), 'DLL gone');
    assert.ok(!fs.existsSync(t.p.dllsTxt), 'dlls.txt gone, as in the download');
    // and on again without the host
    await t.host.close();
    await enablePack(t.def, t.dir, t.cache, t.helper);
    assert.equal((await t.look()).on, true);
  },

  "a player's own dlls.txt comes back byte for byte": async () => {
    const t = await setup();
    await t.get();
    for (const own of ['# my mods\nOther.dll\n', '﻿; note\r\n\r\nC:\\mods\\X.dll\r\n', 'NoNewline.dll']) {
      fs.writeFileSync(t.p.dllsTxt, own, 'utf8');
      await enablePack(t.def, t.dir, t.cache, t.helper);
      const on = fs.readFileSync(t.p.dllsTxt, 'utf8');
      assert.ok(on.startsWith(own.replace(/\s+$/, '')), 'own lines first and unchanged');
      assert.equal(on.split(/\r?\n/).filter(l => l.trim() === 'VanillaHelpers.dll').length, 1);
      // switching on twice adds no second line
      await enablePack(t.def, t.dir, t.cache, t.helper);
      assert.equal(fs.readFileSync(t.p.dllsTxt, 'utf8'), on);
      await disablePack(t.def, t.dir, t.helper);
      const eol = own.includes('\n') && !own.includes('\r\n') ? '\n' : '\r\n';
      assert.equal(fs.readFileSync(t.p.dllsTxt, 'utf8'), own.replace(/\s+$/, '') + eol);
    }
    await t.host.close();
  },

  "a player's file in the way is moved aside, never deleted": async () => {
    const t = await setup();
    await t.get();
    fs.writeFileSync(path.join(t.p.data, 'patch-A.mpq'), 'some other mod');
    fs.writeFileSync(path.join(t.p.data, 'patch-U.mpq'), '4x textures');
    fs.writeFileSync(t.p.dll, 'another version');
    fs.writeFileSync(path.join(t.p.data, 'patch-9.mpq'), 'the client');
    assert.equal((await t.look()).files[0].blocked, true);
    const did = await enablePack(t.def, t.dir, t.cache, t.helper);
    assert.equal((await t.look()).on, true);
    assert.equal(fs.readFileSync(path.join(t.p.replaced, 'patch-A.mpq'), 'utf8'), 'some other mod');
    assert.equal(fs.readFileSync(path.join(t.p.replaced, 'patch-U.mpq'), 'utf8'), '4x textures');
    assert.equal(fs.readFileSync(path.join(t.p.replaced, 'VanillaHelpers.dll'), 'utf8'), 'another version');
    assert.equal(fs.readFileSync(path.join(t.p.data, 'patch-9.mpq'), 'utf8'), 'the client');
    assert.ok(did.some(d => d.includes('patch-U.mpq')));
    // a second file of the same name gets a number
    await disablePack(t.def, t.dir, t.helper);
    fs.writeFileSync(path.join(t.p.data, 'patch-A.mpq'), 'again');
    await enablePack(t.def, t.dir, t.cache, t.helper);
    assert.equal(fs.readFileSync(path.join(t.p.replaced, 'patch-A.mpq.2'), 'utf8'), 'again');
    await t.host.close();
  },

  'a pack installed by hand is taken over without a download': async () => {
    const t = await setup();
    for (const [n, b] of Object.entries(BODY)) fs.writeFileSync(path.join(t.p.data, n), b);
    fs.writeFileSync(t.p.dll, DLL);
    fs.writeFileSync(t.p.dllsTxt, 'VanillaHelpers.dll\r\n');
    let s = await t.look();
    assert.equal(s.on, true, 'on by what is on the disk');
    assert.equal(s.complete, false, 'not verified yet');
    await t.get();
    assert.equal(t.host.log.length, 0, 'no request at all');
    s = await t.look();
    assert.equal(s.complete && s.on, true);
    await t.host.close();
  },

  'a damaged copy of the right size is fetched again': async () => {
    const t = await setup();
    await t.get();
    const stored = path.join(t.p.store, 'patch-T.mpq');
    // The cache goes by size and modification time. A rewrite within the same clock tick as the
    // download keeps both (Windows stamps files with a clock of up to 15.6 ms per tick), so the
    // damage gets a time of its own here, as any damage outside a test has.
    const damage = (file, seed) => {
      fs.writeFileSync(file, bytes(9_000, seed));
      const later = new Date(fs.statSync(file).mtimeMs + 5_000);
      fs.utimesSync(file, later, later);
    };
    damage(stored, 77);
    assert.equal((await t.look()).complete, false, 'the cache no longer fits the file');
    await t.get();
    assert.equal(sha(fs.readFileSync(stored)), t.def.files[2].sha256);
    // the same in Data: kept aside, replaced by a good one in the store
    await enablePack(t.def, t.dir, t.cache, t.helper);
    damage(path.join(t.p.data, 'patch-T.mpq'), 78);
    await t.get();
    assert.ok(fs.existsSync(path.join(t.p.replaced, 'patch-T.mpq')));
    assert.equal(sha(fs.readFileSync(stored)), t.def.files[2].sha256);
    await t.host.close();
  },

  'before the start: archives without the DLL never reach the game': async () => {
    // by hand, DLL forgotten, launcher switch never used (a test client seen on 2026-10-06)
    const t = await setup();
    for (const [n, b] of Object.entries(BODY)) fs.writeFileSync(path.join(t.p.data, n), b);
    assert.equal((await t.look()).unsafe, true);
    const did = await guardPack(t.def, t.dir, t.cache, undefined, t.helper);
    let s = await t.look();
    assert.equal(s.unsafe, false);
    assert.equal(s.active, 0, 'no DLL to be had: the game starts without the pack');
    assert.ok(did.length > 0);
    for (const n of names) assert.ok(inStore(t, n), 'kept in the store');

    // the same with the DLL in the store: the pack stays on and gets its DLL
    const u = await setup();
    await u.get();
    await enablePack(u.def, u.dir, u.cache, u.helper);
    fs.rmSync(u.p.dll);
    fs.rmSync(u.p.dllsTxt);
    assert.equal((await u.look()).unsafe, true);
    await guardPack(u.def, u.dir, u.cache, undefined, u.helper);
    s = await u.look();
    assert.equal(s.on, true);
    assert.equal(s.unsafe, false);

    // only the line was deleted
    fs.rmSync(u.p.dllsTxt);
    await guardPack(u.def, u.dir, u.cache, true, u.helper);
    assert.equal((await u.look()).on, true);
    await t.host.close();
    await u.host.close();
  },

  'before the start: the folder follows the choice': async () => {
    const t = await setup();
    await t.get();
    assert.deepEqual(await guardPack(t.def, t.dir, t.cache, undefined, t.helper), [], 'never chosen: untouched');
    assert.deepEqual(await guardPack(t.def, t.dir, t.cache, false, t.helper), []);
    await guardPack(t.def, t.dir, t.cache, true, t.helper);
    assert.equal((await t.look()).on, true);
    assert.deepEqual(await guardPack(t.def, t.dir, t.cache, true, t.helper), [], 'nothing to do the second time');
    fs.writeFileSync(path.join(t.p.data, 'patch-U.mpq'), '4x');
    await guardPack(t.def, t.dir, t.cache, true, t.helper);
    assert.ok(!inData(t, 'patch-U.mpq'), 'the unsupported mix is cleared');
    await guardPack(t.def, t.dir, t.cache, false, t.helper);
    const s = await t.look();
    assert.equal(s.active, 0);
    assert.ok(!fs.existsSync(t.p.dll) && !fs.existsSync(t.p.dllsTxt));
    await t.host.close();
  },

  'before the start: never a part of the set': async () => {
    const t = await setup();
    await t.get();
    await enablePack(t.def, t.dir, t.cache, t.helper);
    fs.rmSync(path.join(t.p.data, 'patch-B.mpq'));
    await guardPack(t.def, t.dir, t.cache, true, t.helper);
    const s = await t.look();
    assert.equal(s.active, 0, 'one archive missing: the others are switched off');
    assert.equal(s.complete, false);
    // the missing one is fetched, then the choice applies again
    await t.get();
    await guardPack(t.def, t.dir, t.cache, true, t.helper);
    assert.equal((await t.look()).on, true);
    await t.host.close();
  },

  'stopped half-way through a switch: the rule holds, the next start finishes': async () => {
    // switching on stopped after the DLL and one archive
    const t = await setup();
    await t.get();
    fs.copyFileSync(path.join(t.p.store, 'VanillaHelpers.dll'), t.p.dll);
    fs.writeFileSync(t.p.dllsTxt, 'VanillaHelpers.dll\r\n');
    fs.renameSync(path.join(t.p.store, 'patch-A.mpq'), path.join(t.p.data, 'patch-A.mpq'));
    let s = await t.look();
    assert.equal(s.unsafe, false);
    assert.equal(s.on, false);
    await guardPack(t.def, t.dir, t.cache, true, t.helper);
    assert.equal((await t.look()).on, true);

    // switching off stopped after two archives: DLL and line are still there
    fs.renameSync(path.join(t.p.data, 'patch-A.mpq'), path.join(t.p.store, 'patch-A.mpq'));
    fs.renameSync(path.join(t.p.data, 'patch-B.mpq'), path.join(t.p.store, 'patch-B.mpq'));
    s = await t.look();
    assert.equal(s.unsafe, false);
    await guardPack(t.def, t.dir, t.cache, false, t.helper);
    s = await t.look();
    assert.equal(s.active, 0);
    assert.ok(!fs.existsSync(t.p.dll));
    await t.host.close();
  },

  'remove: the space is free, the choice can be made again': async () => {
    const t = await setup();
    t.host.files['/p/patch-A.mpq'].cutAfter = 10_000;
    await code(t.get());
    await t.get();
    await enablePack(t.def, t.dir, t.cache, t.helper);
    fs.writeFileSync(path.join(t.p.data, 'patch-9.mpq'), 'the client');
    await removePack(t.def, t.dir, t.cache, t.helper);
    assert.ok(!fs.existsSync(t.p.store));
    for (const n of names) assert.ok(!inData(t, n));
    assert.ok(!fs.existsSync(t.p.dll) && !fs.existsSync(t.p.dllsTxt));
    assert.ok(inData(t, 'patch-9.mpq'));
    assert.deepEqual(t.cache, {});
    const s = await t.look();
    assert.equal(s.bytesHave, 0);
    await t.get();
    assert.equal((await t.look()).complete, true);
    await t.host.close();
  },

  'DXVK: one DLL out of a release archive, checked twice': async () => {
    const dll = bytes(40_000, 5);
    const archive = tarGz([
      ['dxvk-9/x64/d3d9.dll', bytes(30_000, 6)],
      ['dxvk-9/x32/d3d9.dll', dll],
      ['dxvk-9/x32/dxgi.dll', bytes(1_000, 7)],
    ]);
    assert.deepEqual(tarMember(archive, 'dxvk-9/x32/d3d9.dll'), dll);
    assert.equal(tarMember(archive, 'dxvk-9/x32/nothing.dll'), null);
    assert.equal(tarMember(archive, 'dxvk-9/x32'), null, 'a folder is not a file');

    const t = await setup();
    t.host.files['/dxvk.tar.gz'] = { body: archive };
    const mod = {
      ...DXVK,
      url: `${t.host.url}/dxvk.tar.gz`,
      archiveSize: archive.length,
      archiveSha256: sha(archive),
      member: 'dxvk-9/x32/d3d9.dll',
      size: dll.length,
      sha256: sha(dll),
    };
    const p = modPaths(t.dir, mod);
    const asks = () => t.host.log.filter(r => r.path === '/dxvk.tar.gz').length;

    // a broken transfer is continued
    t.host.files['/dxvk.tar.gz'].cutAfter = Math.floor(archive.length / 2);
    assert.equal(await code(fetchMod(t.dir, { mod })), 'network');
    assert.equal((await inspectMod(t.dir, mod)).stored, false);
    const seenBytes = [];
    await fetchMod(t.dir, { mod, onBytes: n => seenBytes.push(n) });
    assert.ok(t.host.log.at(-1).range, 'continued with a Range request');
    assert.equal(seenBytes.at(-1), archive.length);
    assert.equal(sha(fs.readFileSync(p.stored)), mod.sha256);
    assert.deepEqual(fs.readdirSync(p.store), ['d3d9.dll'], 'only the DLL is kept');
    assert.ok(!fs.existsSync(p.active), 'fetching switches nothing on');
    const before = asks();
    await fetchMod(t.dir, { mod });
    assert.equal(asks(), before, 'a second call fetches nothing');

    // on, off, and the choice before the start
    assert.deepEqual(await guardMod(t.dir, undefined, mod), [], 'never chosen: untouched');
    await enableMod(t.dir, mod);
    assert.equal(sha(fs.readFileSync(p.active)), mod.sha256);
    assert.deepEqual(await inspectMod(t.dir, mod), { stored: true, active: true, other: undefined, foreign: false, partial: 0 });
    assert.deepEqual(await enableMod(t.dir, mod), [], 'twice is once');
    await disableMod(t.dir, mod);
    assert.ok(!fs.existsSync(p.active) && fs.existsSync(p.stored), 'off removes it, the copy stays');
    await guardMod(t.dir, true, mod);
    assert.ok(fs.existsSync(p.active));
    await guardMod(t.dir, false, mod);
    assert.ok(!fs.existsSync(p.active));

    // another d3d9.dll is the player's: moved aside when ours goes in, never removed by "off"
    fs.writeFileSync(p.active, 'another tool');
    assert.equal((await inspectMod(t.dir, mod)).foreign, true);
    assert.deepEqual(await disableMod(t.dir, mod), []);
    assert.equal(fs.readFileSync(p.active, 'utf8'), 'another tool');
    await enableMod(t.dir, mod);
    assert.equal(fs.readFileSync(path.join(p.replaced, 'd3d9.dll'), 'utf8'), 'another tool');
    assert.equal(sha(fs.readFileSync(p.active)), mod.sha256);
    await t.host.close();
  },

  'DXVK: a wrong archive or a wrong DLL never reaches the game folder': async () => {
    const dll = bytes(40_000, 5);
    const archive = tarGz([['dxvk-9/x32/d3d9.dll', dll]]);
    const t = await setup();
    const mod = {
      ...DXVK,
      url: `${t.host.url}/dxvk.tar.gz`,
      archiveSize: archive.length,
      archiveSha256: sha(archive),
      member: 'dxvk-9/x32/d3d9.dll',
      size: dll.length,
      sha256: sha(dll),
    };
    const p = modPaths(t.dir, mod);
    // same size, other bytes
    const other = Buffer.from(archive);
    other[other.length - 9] ^= 0xff;
    t.host.files['/dxvk.tar.gz'] = { body: other };
    assert.equal(await code(fetchMod(t.dir, { mod })), 'corrupt');
    assert.deepEqual(fs.readdirSync(p.store), [], 'the bad archive is gone');
    // a different size: refused before a byte is fetched
    t.host.files['/dxvk.tar.gz'] = { body: Buffer.concat([archive, Buffer.alloc(3)]) };
    assert.equal(await code(fetchMod(t.dir, { mod })), 'changed');
    // the right archive, but the DLL in it is not the pinned one
    t.host.files['/dxvk.tar.gz'] = { body: archive };
    assert.equal(await code(fetchMod(t.dir, { mod: { ...mod, sha256: sha(bytes(40_000, 8)) } })), 'corrupt');
    assert.equal(await code(fetchMod(t.dir, { mod: { ...mod, member: 'dxvk-9/x32/other.dll' } })), 'corrupt');
    assert.ok(!fs.existsSync(p.stored) && !fs.existsSync(p.active));
    await assert.rejects(enableMod(t.dir, mod), e => e.code === 'incomplete');
    // and the real pin is what the release really was (2026-10-06)
    assert.equal(DXVK.member, 'dxvk-3.1.1/x32/d3d9.dll');
    assert.equal(DXVK.sha256.length, 64);
    assert.ok(DXVK.url.startsWith('https://github.com/doitsujin/dxvk/releases/download/v3.1.1/'));
    await t.host.close();
  },

  'DXVK: two versions, one place next to WoW.exe': async () => {
    const t = await setup();
    // the same size on purpose: only the checksum tells them apart
    const make = (version, seed) => {
      const dll = bytes(40_000, seed);
      const archive = tarGz([[`dxvk-${version}/x32/d3d9.dll`, dll]]);
      t.host.files[`/dxvk-${version}.tar.gz`] = { body: archive };
      return {
        ...DXVK,
        version,
        url: `${t.host.url}/dxvk-${version}.tar.gz`,
        archiveSize: archive.length,
        archiveSha256: sha(archive),
        member: `dxvk-${version}/x32/d3d9.dll`,
        size: dll.length,
        sha256: sha(dll),
      };
    };
    const a = make('9.1', 11);
    const b = make('8.7', 12);
    const family = [a, b];
    const pa = modPaths(t.dir, a);
    const pb = modPaths(t.dir, b);
    assert.notEqual(pa.stored, pb.stored, 'each version has its own copy');
    assert.equal(pa.active, pb.active, 'and both go to the same place');

    await fetchMod(t.dir, { mod: a });
    await enableMod(t.dir, a, family);
    // seen from the other version: ours, not another tool's
    assert.deepEqual(await inspectMod(t.dir, b, family), { stored: false, active: false, other: '9.1', foreign: false, partial: 0 });
    // picked but not fetched yet: the game keeps the version it has
    assert.deepEqual(await guardMod(t.dir, true, b, family), []);
    assert.equal(sha(fs.readFileSync(pa.active)), a.sha256);
    await assert.rejects(enableMod(t.dir, b, family), e => e.code === 'incomplete');
    assert.equal(sha(fs.readFileSync(pa.active)), a.sha256, 'a refused switch leaves the file alone');

    await fetchMod(t.dir, { mod: b });
    assert.ok(fs.existsSync(pa.stored) && fs.existsSync(pb.stored), 'both copies are kept');
    assert.deepEqual(await guardMod(t.dir, true, b, family), ['placed d3d9.dll in place of version 9.1']);
    assert.equal(sha(fs.readFileSync(pb.active)), b.sha256);
    assert.deepEqual(await inspectMod(t.dir, b, family), { stored: true, active: true, other: undefined, foreign: false, partial: 0 });
    assert.equal((await inspectMod(t.dir, a, family)).other, '8.7');
    assert.ok(!fs.existsSync(pb.replaced), 'our own other version is not moved aside as a stranger');
    assert.deepEqual(fs.readdirSync(t.dir).filter(n => n.startsWith('d3d9')), ['d3d9.dll'], 'no temporary file is left');
    // back again; and off removes whichever version is there
    await enableMod(t.dir, a, family);
    assert.equal(sha(fs.readFileSync(pa.active)), a.sha256);
    assert.deepEqual(await guardMod(t.dir, false, b, family), ['removed d3d9.dll']);
    assert.ok(!fs.existsSync(pa.active));
    assert.ok(fs.existsSync(pa.stored) && fs.existsSync(pb.stored));
    // why the family is passed: without it the other version would be a stranger
    await enableMod(t.dir, a, family);
    assert.equal((await inspectMod(t.dir, b, [b])).foreign, true);
    await t.host.close();
  },

  'DXVK: the copy launcher 1.2.3 fetched is still used': async () => {
    const t = await setup();
    const dll = bytes(40_000, 5);
    const mod = { ...DXVK, url: `${t.host.url}/gone.tar.gz`, size: dll.length, sha256: sha(dll) };
    const p = modPaths(t.dir, mod);
    fs.mkdirSync(path.dirname(p.legacy), { recursive: true });
    fs.writeFileSync(p.legacy, dll);
    assert.notEqual(p.legacy, p.stored);
    assert.equal((await inspectMod(t.dir, mod)).stored, true);
    await fetchMod(t.dir, { mod }); // nothing to fetch: the address does not even exist
    assert.equal(t.host.log.filter(r => r.path === '/gone.tar.gz').length, 0);
    assert.deepEqual(await enableMod(t.dir, mod), ['placed d3d9.dll']);
    assert.equal(sha(fs.readFileSync(p.active)), mod.sha256);
    // a file of that name that is something else is not taken for it
    fs.rmSync(p.active);
    fs.writeFileSync(p.legacy, 'something else');
    assert.equal((await inspectMod(t.dir, mod)).stored, false);
    await assert.rejects(enableMod(t.dir, mod), e => e.code === 'incomplete');
    await t.host.close();
  },

  'DXVK: the two real versions': async () => {
    assert.deepEqual(DXVK_VERSIONS.map(m => m.version), ['3.1.1', '2.7.1']);
    assert.equal(DXVK_VERSIONS[0], DXVK, 'the default comes first');
    for (const m of DXVK_VERSIONS) {
      assert.equal(m.id, 'dxvk');
      assert.equal(m.name, 'd3d9.dll');
      assert.equal(m.url, `https://github.com/doitsujin/dxvk/releases/download/v${m.version}/dxvk-${m.version}.tar.gz`);
      assert.equal(m.member, `dxvk-${m.version}/x32/d3d9.dll`);
      assert.match(m.sha256, /^[0-9a-f]{64}$/);
      assert.match(m.archiveSha256, /^[0-9a-f]{64}$/);
    }
    assert.notEqual(DXVK.sha256, DXVK_2.sha256);
    assert.notEqual(DXVK.size, DXVK_2.size);
    assert.equal(dxvkVersion('2.7.1'), DXVK_2);
    assert.equal(dxvkVersion(undefined), DXVK);
    assert.equal(dxvkVersion('1.0'), DXVK, 'a pick this launcher does not know falls back to the default');
  },

  'parts: the list, the defaults and what a part requires': async () => {
    const t = await setupParts();
    assert.deepEqual(resolveChoice(t.def), { characters: 'on', world: 'on', textures: 'standard', body: 'off', nights: 'off' });
    assert.deepEqual(resolveChoice(t.def, { textures: 'ultra', body: 'less', nights: 'on', world: 'off' }), {
      characters: 'on', world: 'off', textures: 'ultra', body: 'less', nights: 'on',
    });
    // without the part it requires a part is off; the choice itself is kept and returns
    const picked = { characters: 'off', textures: 'ultra', body: 'regular' };
    assert.deepEqual(resolveChoice(t.def, picked), { characters: 'off', world: 'on', textures: 'off', body: 'off', nights: 'off' });
    assert.equal(resolveChoice(t.def, { ...picked, characters: 'on' }).textures, 'ultra');
    // a choice the list does not know (an older list, a typo in settings.json) is the default
    assert.equal(resolveChoice(t.def, { textures: 'huge', nights: 'maybe' }).textures, 'standard');
    assert.equal(resolveChoice(t.def, { textures: 'on' }).textures, 'standard', "'on' is not a choice of a part with options");
    // a pack without parts is one piece
    assert.deepEqual(resolveChoice({ ...t.def, modules: [] }), {});

    const broken = change => {
      const j = JSON.parse(JSON.stringify(t.list));
      change(j);
      const r = parsePackList({ packs: [j] }, { allowLoopback: true });
      return r.packs.length ? '' : r.refused[0];
    };
    assert.equal(broken(() => undefined), '');
    assert.match(broken(d => (d.files[0].module = 'nothing')), /its part is not listed/);
    assert.match(broken(d => (d.files[3].option = 'huge')), /its option is not listed/);
    assert.match(broken(d => (d.files[0].option = 'standard')), /its option is not listed/, 'a part without options has none');
    assert.match(broken(d => delete d.files[4].store), /listed twice/, 'two files, one name, nowhere to keep the second');
    assert.match(broken(d => (d.files[4].store = 'patch-X.ultra.mpq')), /name of another archive/);
    assert.match(broken(d => (d.files[4].store = '..\\x.mpq')), /hd: /, 'a path as store name');
    assert.match(broken(d => (d.files[4].module = 'body')), /not two choices of one part|option is not listed/);
    assert.match(broken(d => (d.files[4].size = d.files[3].size)), /same size for one place/);
    assert.match(broken(d => (d.modules[0].requires = ['world'])), /not listed before it/);
    assert.match(broken(d => (d.modules[2].default = 'huge')), /default is not one of its options/);
    assert.match(broken(d => (d.modules[2].options[0].id = 'off')), /cannot be told apart|option is not listed/);
    assert.match(broken(d => d.modules.push({ id: 'world', title: 'Again' })), /a part is listed twice/);
    assert.match(broken(d => (d.conflicts = ['patch-U.mpq'])), /its own conflict/);
    await t.host.close();
  },

  'parts: everything is fetched, only the choice is in Data': async () => {
    const t = await setupParts();
    await t.get();
    assert.deepEqual(t.store(), Object.keys(PARTS).sort(), 'all nine in the store, each under its own name');
    assert.deepEqual(t.data(), []);
    // what the player chose came first
    const asked = t.host.log.map(r => r.path).filter(x => x.startsWith('/m/'));
    assert.ok(asked.indexOf('/m/patch-T.mpq') < asked.indexOf('/m/patch-T.ultra.mpq'));
    assert.ok(asked.indexOf('/m/patch-D.mpq') < asked.indexOf('/m/patch-U.mpq'));
    let s = await t.look();
    assert.deepEqual([s.complete, s.usable, s.empty, s.on, s.active], [true, true, false, false, 0]);

    await t.on();
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-T.mpq']);
    assert.equal(t.inData('patch-T.mpq'), t.is('patch-T.mpq'), 'the standard textures');
    assert.deepEqual(t.store(), ['patch-L.less.mpq', 'patch-L.mpq', 'patch-N.mpq', 'patch-T.ultra.mpq', 'patch-U.mpq']);
    s = await t.look();
    assert.deepEqual([s.on, s.unsafe, s.active, s.complete], [true, false, 4, true]);
    assert.equal(sha(fs.readFileSync(t.p.dll)), t.helper.sha256);
    assert.deepEqual(await t.on(), [], 'twice is once');
    // seen with a different choice the same folder is not "on"
    assert.equal((await t.look({ nights: 'on' })).on, false);
    await t.host.close();
  },

  'parts: a changed choice moves files, two choices swap one place': async () => {
    const t = await setupParts();
    await t.get();
    await t.on();
    await t.host.close(); // from here on nothing is fetched

    assert.deepEqual(await t.on({ textures: 'ultra' }), ['switched patch-T.mpq off', 'switched patch-T.ultra.mpq on', 'switched patch-U.mpq on']);
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-T.mpq', 'patch-U.mpq']);
    assert.equal(t.inData('patch-T.mpq'), t.is('patch-T.ultra.mpq'), 'the other file under the same name');
    assert.equal(sha(fs.readFileSync(path.join(t.p.store, 'patch-T.mpq'))), t.is('patch-T.mpq'), 'the standard one waits under its name');
    assert.ok(!fs.existsSync(path.join(t.p.store, 'patch-T.ultra.mpq')));
    assert.equal((await t.look({ textures: 'ultra' })).on, true);

    let choice = { textures: 'ultra', body: 'less', nights: 'on' };
    await t.on(choice);
    assert.equal(t.inData('patch-L.mpq'), t.is('patch-L.less.mpq'));
    assert.ok(t.data().includes('patch-N.mpq'));
    choice = { ...choice, body: 'regular' };
    assert.deepEqual(await t.on(choice), ['switched patch-L.less.mpq off', 'switched patch-L.mpq on']);
    assert.equal(t.inData('patch-L.mpq'), t.is('patch-L.mpq'));
    assert.ok(fs.existsSync(path.join(t.p.store, 'patch-L.less.mpq')));

    // a stranger's file in the place of a chosen one is moved aside, not counted as a choice
    await t.on({ ...choice, textures: 'off' });
    assert.ok(!t.data().includes('patch-T.mpq') && !t.data().includes('patch-U.mpq'));
    fs.writeFileSync(path.join(t.p.data, 'patch-T.mpq'), 'somebody else');
    const did = await t.on({ ...choice, textures: 'standard' });
    assert.ok(did.some(d => d.startsWith('moved another patch-T.mpq to ')), did.join(' | '));
    assert.equal(t.inData('patch-T.mpq'), t.is('patch-T.mpq'));
    assert.equal(fs.readFileSync(path.join(t.p.replaced, 'patch-T.mpq'), 'utf8'), 'somebody else');

    // without the characters their textures and bodies go too; the world stays
    await t.on({ ...choice, characters: 'off' });
    assert.deepEqual(t.data(), ['patch-B.mpq', 'patch-D.mpq', 'patch-N.mpq']);
    assert.equal((await t.look({ ...choice, characters: 'off' })).on, true);
    // nothing chosen: the same as off, the DLL leaves with the last archive
    const none = { characters: 'off', world: 'off', nights: 'off' };
    await t.on(none);
    assert.deepEqual(t.data(), []);
    assert.ok(!fs.existsSync(t.p.dll) && !fs.existsSync(t.p.dllsTxt));
    const s = await t.look(none);
    assert.deepEqual([s.empty, s.on, s.unsafe, s.complete], [true, false, false, true]);
    assert.deepEqual(t.store(), Object.keys(PARTS).sort(), 'all nine back, no checksum was read again');
    assert.deepEqual(await t.guard(true, none), []);
    // and the default again, still without the host
    await t.on();
    assert.equal((await t.look()).on, true);
  },

  'parts: what is chosen suffices; a part that is not here yet waits': async () => {
    const t = await setupParts();
    // the host has only what the default choice needs
    for (const gone of ['patch-T.ultra.mpq', 'patch-U.mpq', 'patch-L.mpq', 'patch-L.less.mpq', 'patch-N.mpq']) delete t.host.files[`/m/${gone}`];
    assert.equal(await code(t.get()), 'network');
    let s = await t.look();
    assert.deepEqual([s.complete, s.usable], [false, true]);
    await t.on();
    assert.equal((await t.look()).on, true);
    assert.deepEqual(await t.guard(true), [], 'the start leaves it alone');

    // the player picks a part whose files never arrived
    const choice = { textures: 'ultra', nights: 'on' };
    s = await t.look(choice);
    assert.deepEqual([s.usable, s.on], [false, false]);
    assert.equal(await code(t.on(choice)), 'incomplete');
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-T.mpq'], 'a refused switch changes nothing');
    // the game still starts with what is there: standard textures, no nights
    assert.deepEqual(await t.guard(true, choice), []);
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-T.mpq']);
    assert.equal(sha(fs.readFileSync(t.p.dll)), t.helper.sha256);
    // half of the part does not count: U alone is not "ultra"
    t.host.files['/m/patch-U.mpq'] = { body: PARTS['patch-U.mpq'], etag: 'tag-patch-U.mpq' };
    await code(t.get(choice));
    assert.equal((await t.look(choice)).usable, false);
    assert.deepEqual(await t.guard(true, choice), []);
    assert.ok(!t.data().includes('patch-U.mpq'));

    // the rest arrives: the next start switches
    for (const [store, body] of Object.entries(PARTS)) t.host.files[`/m/${store}`] = { body, etag: `tag-${store}` };
    await t.get(choice);
    assert.equal((await t.look(choice)).complete, true);
    const did = await t.guard(true, choice);
    assert.deepEqual(did, ['switched patch-T.mpq off', 'switched patch-T.ultra.mpq on', 'switched patch-U.mpq on', 'switched patch-N.mpq on']);
    assert.equal((await t.look(choice)).on, true);
    // chosen off: everything leaves, whichever choice was there
    await t.guard(false, choice);
    assert.deepEqual(t.data(), []);
    assert.deepEqual(t.store(), Object.keys(PARTS).sort());
    await t.host.close();
  },

  'parts: a pack installed before there were parts': async () => {
    const t = await setupParts();
    // as launcher 1.2.7 left it: one piece, with the body file in it, and no file of a newer list
    const before = { ...t.def, modules: [], files: t.def.files.filter(f => !f.store && !['patch-U.mpq', 'patch-N.mpq'].includes(f.name)).map(({ module, option, ...f }) => f) };
    await fetchPack(before, t.dir, t.cache, { helper: t.helper });
    await enablePack(before, t.dir, t.cache, t.helper);
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-L.mpq', 'patch-T.mpq']);
    await t.host.close();

    // the new list: the body part is off by default, three files were never fetched
    let s = await t.look();
    assert.deepEqual([s.on, s.usable, s.complete, s.unsafe], [false, true, false, false]);
    assert.deepEqual(await t.guard(true), ['switched patch-L.mpq off']);
    assert.deepEqual(t.data(), ['patch-A.mpq', 'patch-B.mpq', 'patch-D.mpq', 'patch-T.mpq']);
    assert.deepEqual(t.store(), ['patch-L.mpq'], 'kept, for whoever chooses it');
    s = await t.look();
    assert.deepEqual([s.on, s.usable, s.complete], [true, true, false]);
    assert.equal(sha(fs.readFileSync(t.p.dll)), t.helper.sha256);
    // whoever chose it gets it back without a download
    assert.deepEqual(await t.guard(true, { body: 'regular' }), ['switched patch-L.mpq on']);
    // a player who never used the switch (wish undefined): only the rule, nothing is moved
    assert.deepEqual(await t.guard(undefined), []);
    assert.ok(t.data().includes('patch-L.mpq'));
  },

  'parts: off and remove cover every choice': async () => {
    const t = await setupParts();
    await t.get();
    const choice = { textures: 'ultra', body: 'less', nights: 'on' };
    await t.on(choice);
    await disablePack(t.def, t.dir, t.helper);
    assert.deepEqual(t.data(), []);
    assert.deepEqual(t.store(), Object.keys(PARTS).sort());
    assert.equal(sha(fs.readFileSync(path.join(t.p.store, 'patch-T.ultra.mpq'))), t.is('patch-T.ultra.mpq'), 'back under its own name');
    assert.equal(sha(fs.readFileSync(path.join(t.p.store, 'patch-L.less.mpq'))), t.is('patch-L.less.mpq'));
    assert.equal((await t.look(choice)).complete, true);
    await t.on(choice);
    await removePack(t.def, t.dir, t.cache, t.helper);
    assert.deepEqual(t.data(), []);
    assert.ok(!fs.existsSync(t.p.store));
    assert.deepEqual(Object.keys(t.cache), []);
    await t.host.close();
  },

  'parts: a lost checksum list does not switch an installed pack off': async () => {
    const t = await setupParts();
    await t.get();
    await t.on({ body: 'regular' });
    await t.host.close();
    const forget = () => Object.keys(t.cache).forEach(k => delete t.cache[k]);
    forget();
    // what sits in Data is in use anyway; only what would move INTO Data needs a known checksum
    let s = await t.look();
    assert.deepEqual([s.complete, s.usable, s.on], [false, true, false]);
    assert.deepEqual(await t.guard(true), ['switched patch-L.mpq off']);
    assert.equal((await t.look()).on, true);
    assert.equal(sha(fs.readFileSync(t.p.dll)), t.helper.sha256);
    // a chosen part that sits unchecked in the store is not put into Data: the start keeps what it has
    assert.equal((await t.look({ nights: 'on' })).usable, false);
    assert.deepEqual(await t.guard(true, { nights: 'on' }), []);
    assert.ok(!t.data().includes('patch-N.mpq'));
    assert.equal((await t.look()).on, true, 'and the pack stays on');
    // all of it off and unchecked: nothing is switched on from the store
    await t.guard(false);
    forget();
    assert.deepEqual(await t.guard(true), []);
    assert.deepEqual(t.data(), []);
    assert.ok(!fs.existsSync(t.p.dll));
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
