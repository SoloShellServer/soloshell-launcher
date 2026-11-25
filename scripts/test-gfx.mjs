// Module tests of the Mods tab's graphics mod (src/main/modules/gfxCore.ts): throwaway game
// folders and a throwaway bundle, no network.
//
//   node --experimental-strip-types scripts/test-gfx.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  GFX,
  disableGfx,
  enableGfx,
  gfxPaths,
  guardGfx,
  inspectGfx,
  keepGfxSettings,
  mergeIni,
  readGfxBundle,
  fetchGfxBundle,
  newerGfx,
  parseGfxOffer,
  storedGfxBundle,
  versionAtLeast,
} from '../src/main/modules/gfxCore.ts';

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const bytes = (n, seed) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7 + (i >> 8)) & 255;
  return b;
};

const INI = '; cmproxy\r\n[water]\r\nenable=1    ; the water\r\ntune0=1.5\r\n[shade]\r\nao=1    ; corners\r\naoWide=2.5\r\n[world]\r\nnames=1\r\n';
const LINE = 'cmproxy\\cmproxy.dll';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gfx-'));
let made = 0;
/** a bundle folder as `proxy.py bundle` writes it; `seed` makes another version of the code */
const bundleDir = (version, seed, ini = INI) => {
  const dir = path.join(root, `bundle${++made}`);
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    'cmproxy.dll': bytes(9_000, seed),
    'cmproxy_air_ps.bin': bytes(700, seed + 1),
    'cmproxy_water_vs.bin': bytes(500, seed + 2),
    'cmproxy.ini': Buffer.from(ini, 'utf8'),
  };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  const list = { version, files: Object.entries(files).map(([name, body]) => ({ name, size: body.length, sha256: sha(body) })) };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(list));
  return { dir, files, list };
};
/** an empty game folder with the loader and a dlls.txt of the player's */
const clientDir = (dlls = 'VanillaHelpers.dll\r\n') => {
  const dir = path.join(root, `client${++made}`);
  fs.mkdirSync(path.join(dir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'WoW.exe'), 'x');
  fs.writeFileSync(path.join(dir, 'ssloader.dll'), 'x');
  if (dlls !== null) fs.writeFileSync(path.join(dir, 'dlls.txt'), dlls);
  return dir;
};
const dlls = dir => (fs.existsSync(path.join(dir, 'dlls.txt')) ? fs.readFileSync(path.join(dir, 'dlls.txt'), 'utf8') : null);
/** the mod's own folder in a game folder */
const home = (dir, name = '') => path.join(dir, 'cmproxy', name);
const settings = dir => fs.readFileSync(home(dir, 'cmproxy.ini'), 'utf8');
/** all of the mod that is next to WoW.exe (the layout from before the folder) */
const beside = dir => fs.readdirSync(dir).filter(n => /^cmproxy[._]/i.test(n)).sort();

const tests = {
  'a bundle is read with its checksums; a changed file, a foreign name or a missing list refuse it': async () => {
    const b = bundleDir('cm-1', 1);
    const read = await readGfxBundle(b.dir);
    assert.equal(read.version, 'cm-1');
    assert.equal(read.files.length, 4);
    fs.writeFileSync(path.join(b.dir, 'cmproxy_air_ps.bin'), bytes(700, 99));
    assert.equal(await readGfxBundle(b.dir), undefined);

    const c = bundleDir('cm-1', 2);
    c.list.files.push({ name: 'd3d9.dll', size: 1, sha256: sha(Buffer.from('x')) });
    fs.writeFileSync(path.join(c.dir, 'd3d9.dll'), 'x');
    fs.writeFileSync(path.join(c.dir, 'manifest.json'), JSON.stringify(c.list));
    assert.equal(await readGfxBundle(c.dir), undefined);

    assert.equal(await readGfxBundle(path.join(root, 'nowhere')), undefined);
  },

  'switching on puts everything into the folder cmproxy and names the DLL there; the player\'s lines stay': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir('VanillaHelpers.dll\r\n; mine\r\nother.dll\r\n');
    assert.deepEqual(await inspectGfx(dir, bundle), { listed: false, old: false, files: 'none', ini: false, loader: true });
    const did = await enableGfx(dir, bundle);
    assert.ok(did.some(d => d.includes('placed 3 files')), did.join(' | '));
    for (const f of bundle.files) assert.ok(fs.existsSync(home(dir, f.name)), f.name);
    // none of the mod next to WoW.exe
    assert.deepEqual(beside(dir), []);
    assert.equal(settings(dir), INI);
    assert.equal(dlls(dir), `VanillaHelpers.dll\r\n; mine\r\nother.dll\r\n${LINE}\r\n`);
    assert.equal(GFX.line, LINE);
    const s = await inspectGfx(dir, bundle);
    assert.equal(s.listed, true);
    assert.equal(s.old, false);
    assert.equal(s.files, 'current');
    assert.equal(s.placedVersion, 'cm-1');
    // again: nothing to do
    assert.deepEqual(await enableGfx(dir, bundle), []);
  },

  'switching off takes only our line out; files and settings stay': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir('VanillaHelpers.dll\r\n');
    await enableGfx(dir, bundle);
    fs.writeFileSync(home(dir, 'cmproxy.ini'), INI.replace('enable=1', 'enable=0'));
    const did = await disableGfx(dir);
    assert.equal(did.length, 1);
    assert.equal(dlls(dir), 'VanillaHelpers.dll\r\n');
    assert.ok(fs.existsSync(home(dir, 'cmproxy.dll')));
    assert.ok(settings(dir).includes('enable=0'));
    const s = await inspectGfx(dir, bundle);
    assert.equal(s.listed, false);
    assert.equal(s.files, 'current');
    assert.deepEqual(await disableGfx(dir), []);
  },

  'a line written with a forward slash is ours too': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir();
    await enableGfx(dir, bundle);
    fs.writeFileSync(path.join(dir, 'dlls.txt'), 'VanillaHelpers.dll\r\nCMPROXY/cmproxy.dll\r\n');
    assert.equal((await inspectGfx(dir, bundle)).listed, true);
    assert.deepEqual(await enableGfx(dir, bundle), []);
    await disableGfx(dir);
    assert.equal(dlls(dir), 'VanillaHelpers.dll\r\n');
  },

  'a game folder without dlls.txt gets one, and loses it again when ours was its only line': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir(null);
    await enableGfx(dir, bundle);
    assert.equal(dlls(dir), `${LINE}\r\n`);
    await disableGfx(dir);
    assert.equal(dlls(dir), null);
  },

  'the player\'s settings are kept; settings the file lacks are added in their sections': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-2', 1).dir);
    const dir = clientDir();
    const mine = '[water]\nenable=0    ; switched off by a key\n\n[SHADE]\nAO=0\n';
    fs.mkdirSync(home(dir));
    fs.writeFileSync(home(dir, 'cmproxy.ini'), mine);
    const did = await enableGfx(dir, bundle);
    assert.ok(did.some(d => d.includes('added 3 new settings')), did.join(' | '));
    assert.equal(settings(dir), '[water]\nenable=0    ; switched off by a key\ntune0=1.5\n\n[SHADE]\nAO=0\naoWide=2.5\n[world]\nnames=1\n');
    // a second time nothing is added
    assert.deepEqual(await enableGfx(dir, bundle), []);
  },

  'mergeIni: nothing to add leaves the text as it is, byte for byte': async () => {
    const have = '[water]\r\nenable=0\r\ntune0=9\r\n[shade]\r\nao=1\r\naowide=1\r\n[world]\r\nNames=0';
    const m = mergeIni(have, INI);
    assert.equal(m.added, 0);
    assert.equal(m.text, have);
  },

  'a build placed by hand stays in use until the launcher\'s own is asked for': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir();
    const own = bytes(9_100, 50);
    fs.mkdirSync(home(dir));
    fs.writeFileSync(home(dir, 'cmproxy.dll'), own);
    fs.writeFileSync(home(dir, 'cmproxy_air_ps.bin'), bytes(710, 51));
    assert.equal((await inspectGfx(dir, bundle)).files, 'foreign');
    await enableGfx(dir, bundle);
    assert.ok(fs.readFileSync(home(dir, 'cmproxy.dll')).equals(own));
    assert.ok(dlls(dir).includes(LINE));
    assert.ok(!fs.existsSync(gfxPaths(dir).placed));
    // the check before Play leaves it too
    await guardGfx(dir, true, bundle);
    assert.ok(fs.readFileSync(home(dir, 'cmproxy.dll')).equals(own));
    // asked for
    await enableGfx(dir, bundle, true);
    assert.equal((await inspectGfx(dir, bundle)).files, 'current');
    // ... and a build copied over the launcher's files afterwards is somebody else's again
    fs.writeFileSync(home(dir, 'cmproxy.dll'), own);
    assert.equal((await inspectGfx(dir, bundle)).files, 'foreign');
    await guardGfx(dir, true, bundle);
    assert.ok(fs.readFileSync(home(dir, 'cmproxy.dll')).equals(own));
  },

  // a game folder seen on 2026-10-12: a build placed by hand before the folder existed
  'the layout from before the folder stays in use until asked; then the settings move and the old files go': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-2', 1).dir);
    const dir = clientDir('cmproxy.dll\r\nVanillaHelpers.dll\r\n');
    const own = bytes(9_100, 60);
    const mine = INI.replace('enable=1', 'enable=0').replace('aoWide=2.5\r\n', '').replace('[world]\r\nnames=1\r\n', '');
    fs.writeFileSync(path.join(dir, 'cmproxy.dll'), own);
    fs.writeFileSync(path.join(dir, 'cmproxy_air_ps.bin'), bytes(710, 61));
    fs.writeFileSync(path.join(dir, 'cmproxy_old_thing_ps.bin'), bytes(100, 62));
    fs.writeFileSync(path.join(dir, 'cmproxy.ini'), mine);
    fs.writeFileSync(path.join(dir, 'cmproxy.log'), 'a log');
    fs.writeFileSync(path.join(dir, 'cmproxy-notes.txt'), 'the player\'s own file');

    let s = await inspectGfx(dir, bundle);
    assert.deepEqual(s, { listed: false, old: true, files: 'none', ini: true, loader: true });
    // switching on, and the check before Play: it is on already and stays as it is
    assert.deepEqual(await enableGfx(dir, bundle), []);
    assert.deepEqual(await guardGfx(dir, true, bundle), []);
    assert.deepEqual(await guardGfx(dir, undefined, bundle), []);
    assert.ok(fs.readFileSync(path.join(dir, 'cmproxy.dll')).equals(own));
    assert.equal(dlls(dir), 'cmproxy.dll\r\nVanillaHelpers.dll\r\n');
    assert.ok(!fs.existsSync(home(dir)));

    // "Use this launcher's version"
    const did = await enableGfx(dir, bundle, true);
    assert.ok(did.some(d => d.includes('moved the player')), did.join(' | '));
    assert.ok(did.some(d => d.includes('removed 4 files')), did.join(' | '));
    assert.deepEqual(beside(dir), ['cmproxy-notes.txt'].filter(n => /^cmproxy[._]/i.test(n)));
    assert.ok(fs.existsSync(path.join(dir, 'cmproxy-notes.txt')));
    assert.equal(dlls(dir), `VanillaHelpers.dll\r\n${LINE}\r\n`);
    // every value of the player's is there, the settings the file lacked came in
    assert.equal(settings(dir), mine.replace('ao=1    ; corners\r\n', 'ao=1    ; corners\r\naoWide=2.5\r\n') + '[world]\r\nnames=1\r\n');
    s = await inspectGfx(dir, bundle);
    assert.deepEqual(s, { listed: true, old: false, files: 'current', placedVersion: 'cm-2', ini: true, loader: true });
  },

  'switching off takes the line from before the folder out as well, and leaves that build\'s files': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir('cmproxy.dll\r\nVanillaHelpers.dll\r\n');
    fs.writeFileSync(path.join(dir, 'cmproxy.dll'), bytes(9_100, 70));
    fs.writeFileSync(path.join(dir, 'cmproxy.ini'), INI);
    const did = await disableGfx(dir);
    assert.equal(did.length, 1);
    assert.equal(dlls(dir), 'VanillaHelpers.dll\r\n');
    assert.ok(fs.existsSync(path.join(dir, 'cmproxy.dll')));
    assert.equal((await inspectGfx(dir, bundle)).old, false);
    // switched on again it is no longer in use, so the launcher's own comes, with the settings moved
    await enableGfx(dir, bundle);
    assert.equal(settings(dir), INI);
    assert.deepEqual(beside(dir), []);
    assert.equal(dlls(dir), `VanillaHelpers.dll\r\n${LINE}\r\n`);
  },

  'files an older launcher placed are brought to this launcher\'s version': async () => {
    const one = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const two = await readGfxBundle(bundleDir('cm-2', 7, INI + '[sky]\r\nclouds=1\r\n').dir);
    const dir = clientDir();
    await enableGfx(dir, one);
    const s = await inspectGfx(dir, two);
    assert.equal(s.files, 'older');
    assert.equal(s.placedVersion, 'cm-1');
    const did = await guardGfx(dir, true, two);
    assert.ok(did.some(d => d.includes('cm-2')), did.join(' | '));
    assert.equal((await inspectGfx(dir, two)).files, 'current');
    assert.ok(settings(dir).endsWith('[sky]\r\nclouds=1\r\n'));
  },

  'the check before Play follows the choice and touches nothing without one': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir();
    assert.deepEqual(await guardGfx(dir, undefined, bundle), []);
    assert.ok(!fs.existsSync(home(dir)));
    await guardGfx(dir, true, bundle);
    assert.equal((await inspectGfx(dir, bundle)).listed, true);
    // a launcher without the mod leaves what is on
    assert.deepEqual(await guardGfx(dir, true, undefined), []);
    assert.equal((await inspectGfx(dir, bundle)).listed, true);
    // never used here, yet on: stays on
    assert.deepEqual(await guardGfx(dir, undefined, bundle), []);
    assert.equal((await inspectGfx(dir, bundle)).listed, true);
    await guardGfx(dir, false, bundle);
    assert.equal((await inspectGfx(dir, bundle)).listed, false);
    // off even without the mod in the launcher
    await guardGfx(dir, true, bundle);
    await guardGfx(dir, false, undefined);
    assert.equal((await inspectGfx(dir, bundle)).listed, false);
  },

  'off and on again keeps every setting; a clean re-install too': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir();
    await enableGfx(dir, bundle);
    const mine = INI.replace('enable=1', 'enable=0').replace('aoWide=2.5', 'aoWide=4');
    fs.writeFileSync(home(dir, 'cmproxy.ini'), mine);
    await disableGfx(dir);
    await enableGfx(dir, bundle);
    assert.equal(settings(dir), mine);
    await guardGfx(dir, false, bundle);
    await guardGfx(dir, true, bundle);
    assert.equal(settings(dir), mine);

    // the clean re-install: everything but Data\_packs goes
    assert.equal((await keepGfxSettings(dir)).length, 1);
    for (const name of fs.readdirSync(dir)) if (name !== 'Data') fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'ssloader.dll'), 'x');
    assert.equal((await inspectGfx(dir, bundle)).files, 'none');
    const did = await guardGfx(dir, true, bundle);
    assert.ok(did.some(d => d.includes('back')), did.join(' | '));
    assert.equal(settings(dir), mine);
    assert.equal((await inspectGfx(dir, bundle)).files, 'current');
    // nothing to set aside where there are no settings
    assert.deepEqual(await keepGfxSettings(clientDir()), []);
    // settings still next to WoW.exe (a build from before the folder) are set aside too
    const old = clientDir('cmproxy.dll\r\n');
    fs.writeFileSync(path.join(old, 'cmproxy.ini'), mine);
    assert.equal((await keepGfxSettings(old)).length, 1);
    assert.equal(fs.readFileSync(gfxPaths(old).kept, 'utf8'), mine);
  },

  'the server\'s offer: only the mod\'s own kinds of file, each with size and checksum, and a serial': async () => {
    const b = bundleDir('cm-7', 1);
    const offer = { version: 'cm-7', serial: 7, files: b.list.files };
    const read = parseGfxOffer(offer);
    assert.equal(read.version, 'cm-7');
    assert.equal(read.serial, 7);
    assert.equal(read.files.length, 4);
    assert.equal(parseGfxOffer({ ...offer, minLauncher: '1.2.16' }).minLauncher, '1.2.16');
    assert.equal(parseGfxOffer({ ...offer, minLauncher: '../x' }).minLauncher, undefined);
    // nothing without a serial, nothing with a file of another kind, a path, a duplicate, or without the DLL
    assert.equal(parseGfxOffer({ version: 'cm-7', files: b.list.files }), undefined);
    assert.equal(parseGfxOffer({ ...offer, serial: 0 }), undefined);
    assert.equal(parseGfxOffer({ ...offer, version: '../cm-7' }), undefined);
    for (const name of ['d3d9.dll', 'cmproxy.exe', '..\\cmproxy.dll', 'sub/cmproxy_x.bin', 'manifest.json'])
      assert.equal(parseGfxOffer({ ...offer, files: [...b.list.files, { name, size: 1, sha256: sha(Buffer.from('x')) }] }), undefined, name);
    assert.equal(parseGfxOffer({ ...offer, files: [...b.list.files, b.list.files[1]] }), undefined);
    assert.equal(parseGfxOffer({ ...offer, files: b.list.files.filter(f => f.name !== 'cmproxy.dll') }), undefined);
    assert.equal(parseGfxOffer({ ...offer, files: b.list.files.map(f => ({ ...f, sha256: 'abc' })) }), undefined);
    assert.equal(parseGfxOffer(null), undefined);
    assert.equal(parseGfxOffer({}), undefined);
  },

  'a newer version is fetched whole into the store, checked file by file; nothing half-fetched is ever a version': async () => {
    const b = bundleDir('cm-8', 3);
    const offer = parseGfxOffer({ version: 'cm-8', serial: 8, files: b.list.files });
    const store = path.join(root, `store${++made}`);
    let asked = [];
    const get = async name => (asked.push(name), fs.readFileSync(path.join(b.dir, name)));
    const got = await fetchGfxBundle(store, offer, get);
    assert.equal(got.version, 'cm-8');
    assert.equal(got.serial, 8);
    assert.equal(got.dir, path.join(store, 'cm-8'));
    assert.equal(asked.length, 4);
    for (const f of offer.files) assert.equal(sha(fs.readFileSync(path.join(got.dir, f.name))), f.sha256);
    assert.deepEqual(fs.readdirSync(store), ['cm-8']);
    // here already: nothing is asked for again
    asked = [];
    assert.equal((await fetchGfxBundle(store, offer, get)).serial, 8);
    assert.equal(asked.length, 0);

    // a file that is not what the list says: an error, and no trace of the version
    const c = bundleDir('cm-9', 4);
    const bad = parseGfxOffer({ version: 'cm-9', serial: 9, files: c.list.files });
    await assert.rejects(
      fetchGfxBundle(store, bad, async name => (name === 'cmproxy.dll' ? bytes(9_000, 77) : fs.readFileSync(path.join(c.dir, name)))),
      /not what the server's list says/
    );
    assert.deepEqual(fs.readdirSync(store), ['cm-8']);
    // the connection breaks in the middle: the same
    let n = 0;
    await assert.rejects(fetchGfxBundle(store, bad, async name => {
      if (++n === 3) throw Error('socket hang up');
      return fs.readFileSync(path.join(c.dir, name));
    }), /socket hang up/);
    assert.deepEqual(fs.readdirSync(store), ['cm-8']);
    // a shorter file
    await assert.rejects(fetchGfxBundle(store, bad, async name => fs.readFileSync(path.join(c.dir, name)).subarray(0, 100)), /not what/);
    assert.deepEqual(fs.readdirSync(store), ['cm-8']);
  },

  'the store hands out its newest whole version and clears the rest away': async () => {
    const store = path.join(root, `store${++made}`);
    assert.equal(await storedGfxBundle(store), undefined);
    for (const [version, serial, seed] of [['cm-8', 8, 3], ['cm-10', 10, 5], ['cm-9', 9, 4]]) {
      const b = bundleDir(version, seed);
      await fetchGfxBundle(store, parseGfxOffer({ version, serial, files: b.list.files }), async name => fs.readFileSync(path.join(b.dir, name)));
    }
    fs.mkdirSync(path.join(store, 'cm-11.part'));
    fs.writeFileSync(path.join(store, 'cm-11.part', 'cmproxy.dll'), 'half');
    // a folder that is not a whole version (a file changed after the download)
    fs.cpSync(path.join(store, 'cm-10'), path.join(store, 'cm-12'), { recursive: true });
    fs.writeFileSync(path.join(store, 'cm-12', 'cmproxy.dll'), 'tampered');
    const best = await storedGfxBundle(store);
    assert.equal(best.version, 'cm-10');
    assert.equal(best.serial, 10);
    assert.deepEqual(fs.readdirSync(store), ['cm-10']);
  },

  'the newer of two versions wins; a bundle from before serials loses to any offer': async () => {
    const carried = await readGfxBundle(bundleDir('cm-5', 1).dir);
    assert.equal(carried.serial, 0);
    const b = bundleDir('cm-6', 2);
    const store = path.join(root, `store${++made}`);
    const fetched = await fetchGfxBundle(store, parseGfxOffer({ version: 'cm-6', serial: 6, files: b.list.files }), async name => fs.readFileSync(path.join(b.dir, name)));
    assert.equal(newerGfx(fetched, carried).version, 'cm-6');
    assert.equal(newerGfx(carried, fetched).version, 'cm-6');
    assert.equal(newerGfx(undefined, carried).version, 'cm-5');
    assert.equal(newerGfx(fetched, undefined).version, 'cm-6');
    assert.equal(newerGfx(undefined, undefined), undefined);
    assert.equal(versionAtLeast('1.2.16', '1.2.16'), true);
    assert.equal(versionAtLeast('1.2.16', '1.2.9'), true);
    assert.equal(versionAtLeast('1.2.16', '1.3'), false);
    assert.equal(versionAtLeast('1.10.0', '1.9.9'), true);
  },

  'a fetched version takes the place of the files an older launcher placed, settings kept': async () => {
    const old = await readGfxBundle(bundleDir('cm-5', 1).dir);
    const dir = clientDir();
    await enableGfx(dir, old);
    fs.writeFileSync(home(dir, 'cmproxy.ini'), settings(dir).replace('tune0=1.5', 'tune0=9'));
    const b = bundleDir('cm-6', 2, INI + '[post]\r\nbloom=1\r\n');
    const store = path.join(root, `store${++made}`);
    const fetched = await fetchGfxBundle(store, parseGfxOffer({ version: 'cm-6', serial: 6, files: b.list.files }), async name => fs.readFileSync(path.join(b.dir, name)));
    assert.equal((await inspectGfx(dir, fetched)).files, 'older');
    const did = await guardGfx(dir, true, fetched);
    assert.ok(did.some(d => d.includes('cm-6')), did.join(' | '));
    const s = await inspectGfx(dir, fetched);
    assert.equal(s.files, 'current');
    assert.equal(s.placedVersion, 'cm-6');
    assert.ok(settings(dir).includes('tune0=9'));
    assert.ok(settings(dir).includes('bloom=1'));
  },

  'a game folder without the loader says so': async () => {
    const bundle = await readGfxBundle(bundleDir('cm-1', 1).dir);
    const dir = clientDir();
    fs.rmSync(path.join(dir, 'ssloader.dll'));
    assert.equal((await inspectGfx(dir, bundle)).loader, false);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 8).join('\n      ')}`);
  }
}
fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${Object.keys(tests).length} FAILED` : `\nall ${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
