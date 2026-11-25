// What a server in someone else's hands could try, and what the launcher does about it (1.4.0):
//   - names that leave the folder (safePath.ts): `..`, separators, drive letters, device names, trailing dots
//   - the client manifest without, or with a wrong, signature (signature.ts, clientManifest.ts): refused, nothing
//     changes on the disk, the panel says so; a SIGNED manifest with a `..` name is refused as well
//   - an addon file list with a `..` path (addonsCore.ts): nothing is written outside the staging folder
//   - the unchanged WoW.exe for the game settings (exePatches.ts): taken from the server only when it is the one the
//     signed manifest names, else the local backup
//   - the installed launcher's update (selfUpdateCheck.ts): installed only when version and SHA-512 are the ones in
//     the SIGNED latest.yml
//   - the graphics mod's offer (gfxCore.ts): no version named "." or ".."
// Everything runs against a fake server on 127.0.0.1 with a throwaway key (test-keys.mjs), in a temporary folder.
//
//   node --experimental-strip-types scripts/test-signed-lists.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startHost } from './fake-pack-host.mjs';
import { testKeys } from './test-keys.mjs';
import { inside, isPlainName, within } from '../src/main/modules/safePath.ts';
import { stageFiles } from '../src/main/modules/addonsCore.ts';
import { parseGfxOffer } from '../src/main/modules/gfxCore.ts';
import { httpGet } from '../src/main/modules/packsCore.ts';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(import.meta.url)('esbuild');
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex').toUpperCase();
const keys = testKeys();
const other = testKeys(); // a key the launcher does not carry

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-signed-'));
const host = await startHost({});
const SERVER = `${host.url}/api/launcher`;
const serve = (p, body) => (host.files[p] = { body: Buffer.from(body) });
const drop = p => delete host.files[p];

const logs = [];
const say = level => (...a) => logs.push(`${level}: ${a.map(x => (x instanceof Error ? x.message : String(x))).join(' ')}`);
globalThis.__log = { log: say('log'), warn: say('warn'), error: say('error'), info: say('info') };

/** One module of src/main bundled with stubs (as the updater tests do), loaded with require. */
const bundle = async (entry, stubs) => {
  const out = path.join(root, `${path.basename(entry, '.ts')}.bundle.cjs`);
  await esbuild.build({
    entryPoints: [path.join(launcher, 'src/main/modules', entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'error',
    define: { 'import.meta.env.MAIN_VITE_SERVER_URL': JSON.stringify(SERVER), 'import.meta.env.MAIN_VITE_REALM_LIST': 'undefined' },
    plugins: [{
      name: 'outside-electron',
      setup(b) {
        b.onResolve({ filter: /.*/ }, a => {
          if (stubs[a.path] !== undefined) return { path: a.path, namespace: 'stub' };
          const alias = /^~(common|main)\/(.+)$/.exec(a.path);
          return alias ? { path: path.join(launcher, 'src', alias[1], `${alias[2]}.ts`) } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'js' }));
      },
    }],
  });
  return createRequire(out)(out);
};
const common = {
  'electron-log/main': `export default globalThis.__log;`,
  './preferences': `export default globalThis.__prefs;`,
  './releaseKeys': keys.stub,
};

const client = path.join(root, 'game', 'client');
const parentMarker = path.join(root, 'game', 'KEEP-ME.txt');
fs.mkdirSync(path.join(client, 'Data'), { recursive: true });
fs.writeFileSync(parentMarker, 'a file beside the game folder');
globalThis.__prefs = {
  data: { clientDir: client, version: '1.18.1' },
  userDataDir: path.join(root, 'userData'),
  update(c) { Object.assign(this.data, c); return this.data; },
};
fs.mkdirSync(globalThis.__prefs.userDataDir);

const API = '/api/launcher/file/1.18.1';
const README = Buffer.from('a file of the client');
const file = (name, body) => ({ type: 'file', name, hash: sha1(body), size: body.length });
const tree = (...extra) => JSON.stringify({ build: 1, root: { type: 'dir', name: '', tags: ['allowExtra'], files: [file('readme.txt', README), ...extra] } });
serve(`${API}/readme.txt`, README);
/** the manifest the server sends, and its .sig made with `by` (null: none) */
const offer = (manifest, by = keys) => {
  serve(`${API}/manifest.json`, manifest);
  if (by) serve(`${API}/manifest.json.sig`, by.sign(manifest));
  else drop(`${API}/manifest.json.sig`);
};

const Updater = (await bundle('updater.ts', {
  ...common,
  electron: `export const app = { getPath: () => 'C:\\\\nowhere\\\\launcher.exe' };`,
  './exePatches': `export const patchExecutable = async () => 'patched';`,
})).default;
const refused = async (why) => {
  await Updater.verify();
  assert.equal(Updater.status.state, 'serverUnreachable', `${why}: ${Updater.status.state} ${Updater.status.message ?? ''}`);
  assert.match(Updater.status.message ?? '', /could not be verified/, why);
  await Updater.update();
  assert.ok(!fs.existsSync(path.join(client, 'readme.txt')), `${why}: the update wrote a file`);
  assert.ok(fs.existsSync(parentMarker), `${why}: the file beside the game folder is gone`);
};

const steps = {
  'safePath: plain names pass, everything Windows reads otherwise is refused': () => {
    for (const ok of ['WoW.exe', 'Data', 'patch-9.mpq', 'Interface', 'Blizzard Interface Data (enUS)', '.launcher', 'a..b', 'con-tent.txt', 'na\u00efve-caf\u00e9.blp'])
      assert.ok(isPlainName(ok), ok);
    for (const bad of ['', '.', '..', '...', '.. ', 'a.', 'a ', ' a', 'a/b', 'a\\b', 'C:', 'C:\\Windows', 'x:stream', 'CON', 'nul', 'NUL.txt', 'com1', 'LPT9.log', 'COM\u00b9', 'a\u0000b', 'a\tb', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', null, 7, {}])
      assert.ok(!isPlainName(bad), JSON.stringify(bad));
    assert.equal(inside(root, ['Data', 'x.mpq']), path.join(root, 'Data', 'x.mpq'));
    for (const bad of [['..'], ['Data', '..', '..'], ['C:\\Windows'], ['a/../..'], []])
      assert.throws(() => inside(root, bad), JSON.stringify(bad));
    assert.equal(within(root, []), path.resolve(root));
    assert.throws(() => within(root, ['..']));
    assert.throws(() => within(root, ['a', '..', '..', 'b']));
  },
  'a signed manifest is used': async () => {
    offer(tree());
    await Updater.verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.deepEqual(Updater.status.files.map(f => f.path), ['readme.txt']);
  },
  'no signature: refused, nothing written, the panel says why': async () => {
    offer(tree(), null);
    await refused('no .sig');
  },
  'a signature of other bytes: refused': async () => {
    offer(tree());
    serve(`${API}/manifest.json`, tree(file('extra.dll', Buffer.from('a program'))));
    await refused('signature of other bytes');
  },
  'a key the launcher does not carry: refused': async () => {
    offer(tree(), other);
    await refused('unknown key');
  },
  'SIGNED, but a `del` of ".." (the folder above the game): refused, it stays': async () => {
    offer(tree({ type: 'del', name: '..' }));
    await refused('del ..');
  },
  'SIGNED, but an exact folder named "..": refused, nothing beside the game folder goes': async () => {
    offer(tree({ type: 'dir', name: '..', files: [] }));
    await refused('dir ..');
  },
  'SIGNED, but names with a separator, a drive or a device: refused': async () => {
    for (const name of ['..\\evil.dll', 'Data/evil.dll', 'C:\\evil.dll', 'NUL', 'evil.dll.'])
      offer(tree(file(name, Buffer.from('x')))), await refused(name);
  },
  'and with a signed, clean manifest the update runs': async () => {
    offer(tree());
    await Updater.verify();
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.ok(fs.readFileSync(path.join(client, 'readme.txt')).equals(README));
  },
  'addon file list with "../": the addon stops, nothing outside its staging folder': async () => {
    const staging = path.join(root, 'AddOns', '.Demo.soloshell-new');
    const body = Buffer.from('print("x")');
    serve('/addon/Demo/evil.lua', body);
    for (const p of ['../evil.lua', '../../evil.lua', 'Sub/../../evil.lua', 'C:/evil.lua', 'a\\..\\..\\evil.lua']) {
      await assert.rejects(
        stageFiles(httpGet, () => `${host.url}/addon/Demo/evil.lua`, [{ path: p, hash: sha1(body), size: body.length }], staging),
        /refuses/, p);
      assert.ok(!fs.existsSync(path.join(root, 'AddOns', 'evil.lua')) && !fs.existsSync(path.join(root, 'evil.lua')), p);
    }
    await stageFiles(httpGet, () => `${host.url}/addon/Demo/evil.lua`, [{ path: 'Sub/ok.lua', hash: sha1(body), size: body.length }], staging);
    assert.ok(fs.existsSync(path.join(staging, 'Sub', 'ok.lua')));
  },
  'graphics mod offer: a version "." or ".." is nothing the launcher takes': () => {
    const files = ['cmproxy.dll', 'cmproxy.ini'].map(name => ({ name, size: 1, sha256: 'a'.repeat(64) }));
    assert.ok(parseGfxOffer({ version: '1.2.0', serial: 3, files }), 'a plain offer');
    for (const version of ['.', '..', '...', '../x', 'a/b'])
      assert.equal(parseGfxOffer({ version, serial: 3, files }), undefined, version);
  },
};

// ---- the unchanged WoW.exe of the game settings ----
const exeStep = async () => {
  const exe = path.join(client, 'WoW.exe');
  const make = marker => {
    const b = Buffer.alloc(0x470000);
    b.write('MZ', 0);
    b.write(marker, 0x2000);
    return b;
  };
  const LOCAL = make('LOCAL-EXE');
  const SERVER_EXE = make('SERVER-EXE');
  fs.writeFileSync(exe, LOCAL);
  const { patchExecutable } = await bundle('exePatches.ts', {
    ...common,
    './gameProcess': `export const isGameRunning = async () => false;`,
  });
  const marker = () => fs.readFileSync(exe).subarray(0x2000, 0x200a).toString().replace(/\0+$/, '');
  globalThis.__prefs.data.version = undefined; // clientFileUrl asks /file/latest/
  const L = '/api/launcher/file/latest';
  const listing = body => JSON.stringify({ build: 2, root: { type: 'dir', name: '', files: [file('WoW.exe', body)] } });

  // the server's exe is not the one its signed manifest names: the local backup is used
  serve(`${L}/manifest.json`, listing(SERVER_EXE));
  serve(`${L}/manifest.json.sig`, keys.sign(listing(SERVER_EXE)));
  serve(`${L}/WoW.exe`, make('EVIL-EXE'));
  assert.equal(await patchExecutable(), 'patched');
  assert.equal(marker(), 'LOCAL-EXE', 'a server exe outside the signed list was taken');
  assert.ok(logs.some(l => /not the one its signed file list names/.test(l)), 'the log names the mismatch');

  // unsigned manifest: the local backup as well
  drop(`${L}/manifest.json.sig`);
  serve(`${L}/WoW.exe`, SERVER_EXE);
  assert.equal(await patchExecutable(), 'patched');
  assert.equal(marker(), 'LOCAL-EXE', 'an exe was taken with an unsigned list');

  // signed and matching: the server's exe
  serve(`${L}/manifest.json.sig`, keys.sign(listing(SERVER_EXE)));
  assert.equal(await patchExecutable(), 'patched');
  assert.equal(marker(), 'SERVER-EXE');
};
steps['WoW.exe for the game settings: from the server only as the signed manifest names it'] = exeStep;

// ---- the installed launcher's update ----
steps['launcher update: installed only with the version and SHA-512 of the SIGNED latest.yml'] = async () => {
  const { checkUpdateFile } = await bundle('selfUpdateCheck.ts', common);
  const setup = path.join(root, 'setup-1.4.0.exe');
  fs.writeFileSync(setup, 'the installer');
  const sum = crypto.createHash('sha512').update('the installer').digest('base64');
  const yml = (v, s) => `version: ${v}\nfiles:\n  - url: soloshell-launcher-setup-${v}.exe\n    sha512: ${s}\n    size: 13\npath: soloshell-launcher-setup-${v}.exe\nsha512: ${s}\nreleaseDate: '2026-11-20T20:00:00.000Z'\n`;
  const U = '/api/launcher/update';
  const feed = (text, by = keys) => {
    serve(`${U}/latest.yml`, text);
    if (by) serve(`${U}/latest.yml.sig`, by.sign(text));
    else drop(`${U}/latest.yml.sig`);
  };
  feed(yml('1.4.0', sum));
  await checkUpdateFile(httpGet, SERVER, '1.4.0', setup);
  await assert.rejects(checkUpdateFile(httpGet, SERVER, '1.4.1', setup), /is for 1\.4\.0/);
  fs.writeFileSync(setup, 'another installer');
  await assert.rejects(checkUpdateFile(httpGet, SERVER, '1.4.0', setup), /not the one/);
  fs.writeFileSync(setup, 'the installer');
  feed(yml('1.4.0', sum), null);
  await assert.rejects(checkUpdateFile(httpGet, SERVER, '1.4.0', setup), /no signature/);
  feed(yml('1.4.0', sum), other);
  await assert.rejects(checkUpdateFile(httpGet, SERVER, '1.4.0', setup), /does not know/);
  feed(yml('1.4.0', sum));
  serve(`${U}/latest.yml`, yml('1.4.0', crypto.createHash('sha512').update('evil').digest('base64')));
  await assert.rejects(checkUpdateFile(httpGet, SERVER, '1.4.0', setup), /does not match/);
};

// ---- 1.4.1: Clean re-install, the catalog, the collection lists, the pack list, the portable update ----
steps['Clean re-install empties only a folder that holds the game, never another one'] = async () => {
  const other = path.join(root, 'not-a-game');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'precious.txt'), 'a file the player made');
  const before = { ...globalThis.__prefs.data };
  globalThis.__prefs.data.clientDir = other;
  // the manifest of `offer` (the WoW.exe step before asked /file/latest/)
  globalThis.__prefs.data.version = '1.18.1';
  try {
    offer(tree());
    await Updater.update(true);
    assert.equal(Updater.status.state, 'failed', Updater.status.message);
    assert.match(Updater.status.message ?? '', /only a folder that holds the game/);
    assert.ok(fs.existsSync(path.join(other, 'precious.txt')), 'the folder was emptied');
    // the game's own WoW.exe names itself 1.18.1 (7272) at these offsets (clientVersion.ts)
    const exe = Buffer.alloc(0x438000);
    exe.write('7272', 0x437bfc, 'latin1');
    exe.write('1.18.1', 0x437c04, 'latin1');
    fs.writeFileSync(path.join(other, 'WoW.exe'), exe);
    await Updater.update(true);
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.ok(!fs.existsSync(path.join(other, 'precious.txt')), 'a game folder is emptied');
    assert.ok(fs.readFileSync(path.join(other, 'readme.txt')).equals(README));
  } finally {
    Object.assign(globalThis.__prefs.data, before);
  }
};

steps['addon catalog and collection lists: used only signed, folders only plain names'] = async () => {
  const { fetchCatalog, fetchCollectionFiles } = await bundle('addonCatalog.ts', common);
  const catalog = JSON.stringify({
    git: [{ name: 'Atlas', git: 'https://github.com/x/Atlas.git' }, { name: '..', git: 'https://github.com/x/evil.git' }],
    collection: { source: { repo: 'r', commit: 'c', label: 'l' }, addons: [{ folder: 'Demo', entry: 'Demo', toc: {}, files: 1, size: 1, hash: 'a' }, { folder: '..\\..\\x', entry: 'x', toc: {}, files: 1, size: 1, hash: 'b' }] },
  });
  serve('/api/launcher/catalog.json', catalog);
  serve('/api/launcher/catalog.json.sig', keys.sign(catalog));
  const got = await fetchCatalog(httpGet, SERVER);
  assert.deepEqual(got.git.map(e => e.name), ['Atlas']);
  assert.deepEqual(got.collection.addons.map(a => a.folder), ['Demo']);
  serve('/api/launcher/catalog.json.sig', other.sign(catalog));
  assert.deepEqual(await fetchCatalog(httpGet, SERVER), { git: [], collection: null }, 'a foreign signature');
  drop('/api/launcher/catalog.json.sig');
  assert.deepEqual(await fetchCatalog(httpGet, SERVER), { git: [], collection: null }, 'no signature');

  const list = JSON.stringify([{ path: 'Demo.toc', hash: 'A'.repeat(40), size: 3 }]);
  serve('/api/launcher/addon/Demo/manifest.json', list);
  serve('/api/launcher/addon/Demo/manifest.json.sig', keys.sign(list));
  assert.equal((await fetchCollectionFiles(httpGet, SERVER, 'Demo'))[0].path, 'Demo.toc');
  serve('/api/launcher/addon/Demo/manifest.json', JSON.stringify([{ path: 'Demo.toc', hash: 'B'.repeat(40), size: 3 }]));
  await assert.rejects(fetchCollectionFiles(httpGet, SERVER, 'Demo'), /does not match/);
  drop('/api/launcher/addon/Demo/manifest.json.sig');
  await assert.rejects(fetchCollectionFiles(httpGet, SERVER, 'Demo'), /no signature/);
};

steps['pack list: what a pack is comes only from the signed list'] = async () => {
  const { signedPackDefs } = await bundle('packList.ts', common);
  // a list as website/scripts/build-launcher-lists.mts writes it, signed with the test key here
  const id = 'hd';
  const real = JSON.stringify({
    packs: [{
      id,
      title: 'HD graphics',
      notes: 'New textures.',
      credit: { name: 'An author', url: 'https://example.org' },
      files: [{ name: 'patch-V.mpq', url: 'pack/hd/patch-V.mpq', size: 3, sha256: 'a'.repeat(64) }],
    }],
    mods: ['dxvk'],
  });
  serve('/api/launcher/pack-list.json', real);
  serve('/api/launcher/pack-list.json.sig', keys.sign(real));
  const defs = await signedPackDefs(httpGet, SERVER, [id, 'not-in-the-list'], true);
  assert.deepEqual(defs.map(d => d.id), [id]);
  serve('/api/launcher/pack-list.json', real.replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${'0'.repeat(64)}"`));
  assert.deepEqual(await signedPackDefs(httpGet, SERVER, [id], true), [], 'a changed list');
  drop('/api/launcher/pack-list.json.sig');
  assert.deepEqual(await signedPackDefs(httpGet, SERVER, [id], true), [], 'no signature');
};

steps['portable update: only the exe the signed portable.json names, swapped once the old one is free'] = async () => {
  const { fetchPortableOffer, downloadPortable, swapAfterExit, canWriteBeside, removeOldPortable } = await bundle('portableUpdate.ts', common);
  const NEW = Buffer.from('MZ the new portable launcher '.repeat(2000));
  const feed = (body, by = keys) => {
    serve('/api/launcher/update/portable.json', body);
    if (by) serve('/api/launcher/update/portable.json.sig', by.sign(body));
    else drop('/api/launcher/update/portable.json.sig');
  };
  const sums = b => ({ sha1: sha1(b), sha512: crypto.createHash('sha512').update(b).digest('base64') });
  const good = JSON.stringify({ version: '9.9.9', name: 'SoloLauncher.exe', size: NEW.length, ...sums(NEW) });
  serve('/api/launcher/update/SoloLauncher.exe', NEW);

  feed(good, null);
  await assert.rejects(fetchPortableOffer(httpGet, SERVER), /no signature/);
  feed(JSON.stringify({ version: '9.9.9', name: '..\\evil.exe', size: NEW.length, ...sums(NEW) }));
  await assert.rejects(fetchPortableOffer(httpGet, SERVER), /no usable/);
  feed(good);
  const offerNow = await fetchPortableOffer(httpGet, SERVER);
  const dir = path.join(root, 'portable', '.launcher', 'update');
  // the server hands out an exe other than the signed one: nothing stays
  serve('/api/launcher/update/SoloLauncher.exe', Buffer.from(NEW.toString().replace('new', 'bad')));
  await assert.rejects(downloadPortable(httpGet, SERVER, offerNow, dir), /SHA1|not the one/);
  assert.ok(!fs.existsSync(path.join(dir, 'SoloLauncher-9.9.9.exe')), 'a wrong exe stayed');
  serve('/api/launcher/update/SoloLauncher.exe', NEW);
  const file = await downloadPortable(httpGet, SERVER, offerNow, dir);
  assert.ok(fs.readFileSync(file).equals(NEW));

  // The swap. The portable wrapper keeps its own exe OPEN while the launcher runs (not only mapped), so
  // it cannot be renamed until it has ended: here a PowerShell holds the "running" exe open without
  // delete sharing for a few seconds, as the wrapper does. The run of swapAfterExit must wait for it,
  // then put the new exe in place and start it. Two harmless system exes stand in: the old one is
  // ping.exe, the new one hostname.exe (it prints the name and ends when the run starts it).
  const sys = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const running = path.join(root, 'portable', 'SoloLauncher.exe');
  const fresh = path.join(root, 'portable', '.launcher', 'update', 'SoloLauncher-9.9.9.exe');
  fs.copyFileSync(path.join(sys, 'PING.EXE'), running);
  fs.copyFileSync(path.join(sys, 'HOSTNAME.EXE'), fresh);
  assert.ok(await canWriteBeside(running), 'the test folder is not writable');
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command',
    `$f = [IO.File]::Open($env:HOLD, 'Open', 'Read', 'Read'); Start-Sleep -Seconds 4; $f.Close()`], { env: { ...process.env, HOLD: running }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 1500));
  assert.throws(() => fs.renameSync(running, `${running}.probe`), /EBUSY|EPERM/, 'the stand-in wrapper does not hold the exe');
  await swapAfterExit(running, fresh);
  const want = fs.readFileSync(path.join(sys, 'HOSTNAME.EXE'));
  for (let i = 0; i < 60 && !(fs.existsSync(running) && fs.readFileSync(running).equals(want)); i++)
    await new Promise(r => setTimeout(r, 250));
  assert.ok(fs.readFileSync(running).equals(want), 'the new exe is not in place once the old one was free');
  assert.ok(fs.readFileSync(`${running}.old`).equals(fs.readFileSync(path.join(sys, 'PING.EXE'))), 'the old exe is not kept as .old');
  assert.ok(!fs.existsSync(fresh), 'the downloaded exe was not moved');
  await new Promise(r => (holder.exitCode !== null ? r() : holder.once('exit', r)));
  await removeOldPortable(running);
  assert.ok(!fs.existsSync(`${running}.old`), 'the .old stayed');
};

let failed = 0;
for (const [name, step] of Object.entries(steps)) {
  try {
    await step();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`);
  }
}
await host.close();
// the exe the swap run started a moment ago may still be held (by itself or a virus scanner): retry, and a
// folder that stays is not a failure of the launcher
try {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
} catch (e) {
  console.log(`(the test folder ${root} stays: ${e.code ?? e.message})`);
}
if (failed) console.log(logs.slice(-12).join('\n'));
console.log(failed ? `${failed} failed` : `all ${Object.keys(steps).length} passed`);
process.exit(failed ? 1 : 0);
