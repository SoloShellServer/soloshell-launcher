// Runs the client updater itself (src/main/modules/updater.ts: verify and update) outside Electron,
// against scripts/fake-pack-host.mjs and a throwaway client folder: a download that breaks off
// must end as "Failed to download <file>: <cause>", its part must survive Retry and be continued
// with a Range request, the bar must not step back, and parts nothing continues must go at the
// next verify. A file another program holds open (Windows only, hold-open.mjs) must end the same
// way, with that cause, after the updater's own wait of LOCK_WAIT_MS (10 s: that step is slow).
// test-updater-downloads.mjs covers the transfer alone; this covers how updater.ts uses it.
//
//   node scripts/test-updater-run.mjs
//
// updater.ts imports Electron, so it is bundled here with the esbuild that comes with electron-vite
// (into a temp folder, nothing is written into the project): Electron, the log, the preferences
// and the exe settings are stubs, everything else is the launcher's own code. The
// manifest has no MPQ entries, as the one build-client.mjs writes has none. The updater refuses
// to work while a WoW.exe runs on this computer; the test then stops and says so.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startHost } from './fake-pack-host.mjs';
import { CAN_HOLD, hold } from './hold-open.mjs';
import { testKeys } from './test-keys.mjs';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(import.meta.url)('esbuild');

const bytes = (n, seed) => {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7 + (i >> 8)) & 255;
  return b;
};
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex').toUpperCase();
const entry = (name, body) => ({ type: 'file', name, hash: sha1(body), size: body.length });
const dir = (name, files) => ({ type: 'dir', name, files, tags: ['allowExtra'] });

// ---- the server: a manifest of three files, as build-client.mjs writes it ----
const API = '/api/launcher/file/1.18.1';
const BIG = bytes(2_000_000, 1);
const FIRST = Buffer.from('a small file before the big one');
const README = Buffer.from('a file in the client root');
/** what the manifest says the big file is; the host may serve something else for a while */
let listed = BIG;
const manifest = () => ({
  build: 1,
  root: dir('', [dir('Data', [entry('a-first.txt', FIRST), entry('patch-9.mpq', listed)]), entry('readme.txt', README)]),
});
const keys = testKeys();
const host = await startHost({
  [`${API}/manifest.json`]: { json: manifest },
  // signed with the test key, as release-sign.mjs signs the real one (the launcher takes it only that way)
  [`${API}/manifest.json.sig`]: { json: () => JSON.parse(keys.sign(JSON.stringify(manifest()))) },
  [`${API}/Data/a-first.txt`]: { body: FIRST },
  // slow enough for the bar to be told of bytes inside the file (every 250 ms)
  [`${API}/Data/patch-9.mpq`]: { body: BIG, bps: 2_000_000 },
  [`${API}/readme.txt`]: { body: README },
});
const served = host.files[`${API}/Data/patch-9.mpq`];
const publish = body => ((listed = body), (served.body = body));

// ---- the client folder: an older file, parts nothing continues, a player's own files ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-updater-run-'));
const client = path.join(root, 'client');
const data = path.join(client, 'Data');
fs.mkdirSync(data, { recursive: true });
const OLD = Buffer.from('the file of the installed client');
fs.writeFileSync(path.join(data, 'patch-9.mpq'), OLD);
const PLAYERS = ['notes.part', 'patch-A.mpq'];
for (const f of ['patch-9.mpq.0A1B2C3D.part', 'gone.mpq.11111111.part', ...PLAYERS]) fs.writeFileSync(path.join(data, f), 'x');
fs.writeFileSync(path.join(client, 'stray.exe.22222222.part'), 'x');

const logs = [];
const say = level => (...a) => logs.push(`${level}: ${a.map(x => (x instanceof Error ? x.message : String(x))).join(' ')}`);
globalThis.__log = { log: say('log'), warn: say('warn'), error: say('error') };
globalThis.__prefs = { data: { clientDir: client, version: '1.18.1' }, userDataDir: path.join(root, 'userData'), update(c) { Object.assign(this.data, c); return this.data; } };
fs.mkdirSync(globalThis.__prefs.userDataDir);
// update() prints the error it ends with; here that is the expected "Failed to download"
console.error = say('console');

// ---- the launcher's updater, bundled ----
const stubs = {
  electron: `export const app = { getPath: () => 'C:\\\\nowhere\\\\launcher.exe' };`,
  'electron-log/main': `export default globalThis.__log;`,
  './exePatches': `export const patchExecutable = async () => 'patched';`,
  './preferences': `export default globalThis.__prefs;`,
  './releaseKeys': keys.stub,
};
const out = path.join(root, 'updater.bundle.cjs');
await esbuild.build({
  entryPoints: [path.join(launcher, 'src/main/modules/updater.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'error',
  define: {
    'import.meta.env.MAIN_VITE_SERVER_URL': JSON.stringify(`${host.url}/api/launcher`),
    'import.meta.env.MAIN_VITE_REALM_LIST': 'undefined',
  },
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
const Updater = createRequire(out)(out).default;

const seen = [];
Updater.observe().subscribe({ next: s => seen.push(s) });
const names = () => fs.readdirSync(data).sort();
const inData = (...more) => [...PLAYERS, 'patch-9.mpq', ...more].sort();
const ranges = () => host.log.filter(l => l.path.endsWith('patch-9.mpq')).map(l => l.range);
const changes = () => (Updater.status.files ?? []).map(f => `${f.change} ${f.path}`);
const partOf = body => `patch-9.mpq.${sha1(body).slice(0, 8)}.part`;
const installed = () => fs.readFileSync(path.join(data, 'patch-9.mpq'));
/** the bar while updating: the fractions it showed, which must never step back or pass the end */
const bar = from => {
  const p = seen.slice(from).filter(s => s.state === 'updating' && s.progress >= 0).map(s => s.progress);
  for (let i = 1; i < p.length; i++) assert.ok(p[i] >= p[i - 1], `the bar went back from ${p[i - 1]} to ${p[i]}`);
  assert.ok(p.every(x => x <= 1), `the bar passed the end: ${Math.max(...p)}`);
  return p;
};
/**
 * What the panel shows when a download fails: the file, then why. A server that breaks the
 * connection off ends the body as ECONNRESET ("aborted"); a file the manifest does not name
 * ends as the SHA1 that arrived against the one the manifest says (the host's port is random).
 */
const CUT = /^Failed to download Data\\patch-9\.mpq: the connection broke off\. Retry continues where it stopped \((ECONNRESET|ERR_STREAM_PREMATURE_CLOSE)\)$/;
const SWAPPED = new RegExp(`^Failed to download Data\\\\patch-9\\.mpq: ${host.url.replace(/\W/g, '\\$&')}${API.replace(/\W/g, '\\$&')}/Data/patch-9\\.mpq arrived with SHA1 [0-9A-F]{40}, the manifest says [0-9A-F]{40}$`);
const HELD = /^Failed to download Data\\patch-9\.mpq: (another program has the file open|Windows refuses to write the file: another program has it open, or it is read-only)\. Close WoW and any tool that reads the game files, then click Retry \((EBUSY|EPERM|EACCES)\)$/;
const SKIP = Symbol('skip');
const verify = async () => {
  await Updater.verify();
  if (Updater.status.state === 'gameRunning') {
    console.log('WoW is running on this computer: the updater refuses to work. Close it and run the test again.');
    await host.close();
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(2);
  }
};

let have = 0;
const steps = {
  'verify: lists the three files, never a part, and removes the parts nothing continues': async () => {
    await verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.deepEqual(changes(), ['new Data\\a-first.txt', 'changed Data\\patch-9.mpq', 'new readme.txt']);
    assert.deepEqual(names(), inData());
    assert.ok(!fs.existsSync(path.join(client, 'stray.exe.22222222.part')));
    assert.ok(logs.some(l => /Removed unfinished downloads .*gone\.mpq\.11111111\.part/.test(l)), logs.join('\n'));
  },

  'update, the connection breaks in the big file: "Failed to download", the old file and the part stay': async () => {
    served.cutAfter = 800_000;
    const from = seen.length;
    await Updater.update();
    assert.equal(Updater.status.state, 'failed');
    assert.match(Updater.status.message, CUT);
    assert.deepEqual(names(), inData('a-first.txt', partOf(BIG)));
    assert.ok(installed().equals(OLD));
    have = fs.statSync(path.join(data, partOf(BIG))).size;
    assert.ok(have > 0 && have <= 800_000, `the part has ${have} bytes`);
    assert.deepEqual(ranges(), [null]);
    bar(from);
  },

  'Retry (verify): the part is kept, what arrived is not listed again': async () => {
    await verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.deepEqual(changes(), ['changed Data\\patch-9.mpq', 'new readme.txt']);
    assert.equal(fs.statSync(path.join(data, partOf(BIG))).size, have);
  },

  'update: continues the part with a Range request; the bar starts at the part and never steps back': async () => {
    const from = seen.length;
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.deepEqual(ranges(), [null, `bytes=${have}-`]);
    assert.ok(installed().equals(BIG));
    assert.ok(fs.readFileSync(path.join(client, 'readme.txt')).equals(README));
    assert.deepEqual(names(), inData('a-first.txt'));
    const p = bar(from);
    // inside the big file the bar is told of the part's bytes at once, not from zero again
    const total = BIG.length + README.length + 1;
    const inFile = p.filter(x => x > 0 && x < BIG.length / total);
    assert.ok(inFile.length > 0, `no report inside the file: ${p.join(', ')}`);
    assert.ok(inFile[0] >= have / total, `the first report inside the file is ${inFile[0]}, the part is ${have / total}`);
    await verify();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
  },

  'a new build breaks off, then the server publishes another: the old part goes, the file starts at 0': async () => {
    const NEXT = bytes(2_000_000, 2);
    publish(NEXT);
    served.cutAfter = 800_000;
    await verify();
    assert.deepEqual(changes(), ['changed Data\\patch-9.mpq']);
    await Updater.update();
    assert.match(Updater.status.message, CUT);
    assert.ok(names().includes(partOf(NEXT)));

    publish(bytes(2_000_000, 3));
    host.log.length = 0;
    await verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.ok(!names().includes(partOf(NEXT)), 'the part of the build before is still there');
    const from = seen.length;
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.deepEqual(ranges(), [null]);
    assert.ok(installed().equals(listed));
    assert.deepEqual(names(), inData('a-first.txt'));
    bar(from);
  },

  'the server swaps the file under the manifest the launcher holds: failed, never a mix, Retry gets it': async () => {
    const before = installed();
    const SWAP = bytes(2_000_000, 4);
    const FINAL = bytes(2_000_000, 5);
    publish(SWAP);
    served.cutAfter = 800_000;
    await verify();
    await Updater.update();
    assert.equal(Updater.status.state, 'failed');
    // a deploy replaces the file; the launcher goes on with the manifest that names SWAP.
    // The panel offers only Retry (a verify) here - update() right away is the worst case.
    served.body = FINAL;
    host.log.length = 0;
    Updater.current = { state: 'updateAvailable' };
    await Updater.update();
    assert.match(Updater.status.message, SWAPPED);
    assert.deepEqual(ranges().length, 1, 'the part was not continued');
    assert.ok(installed().equals(before), 'a mixed file was moved into place');
    assert.ok(!names().includes(partOf(SWAP)), 'the mixed part is still there');
    assert.ok(logs.some(l => /arrived with SHA1 [0-9A-F]{40}, the manifest says/.test(l)), logs.join('\n'));
    listed = FINAL;
    await verify();
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.ok(installed().equals(FINAL));
    assert.deepEqual(names(), inData('a-first.txt'));
  },

  // 2026-10-27, a patch-S.mpq: the new file arrived whole and stayed a part, because
  // another program had the old one open - and the panel only said "Failed to download".
  'update, another program holds the installed file open: the cause in the panel after the wait, the part stays whole, Retry moves it without a request': async () => {
    if (!CAN_HOLD) return SKIP;
    const before = installed();
    const NEXT = bytes(2_000_000, 6);
    publish(NEXT);
    await verify();
    assert.deepEqual(changes(), ['changed Data\\patch-9.mpq']);
    host.log.length = 0;
    const release = hold(path.join(data, 'patch-9.mpq'));
    let ms;
    try {
      const started = Date.now();
      await Updater.update();
      ms = Date.now() - started;
    } finally {
      release();
    }
    assert.equal(Updater.status.state, 'failed');
    assert.match(Updater.status.message, HELD);
    // the log keeps what Node said, for whoever reads it
    assert.ok(logs.some(l => /^error: Failed to download Data\\patch-9\.mpq (EBUSY|EPERM|EACCES): .*rename/.test(l)), logs.join('\n'));
    // the updater's own wait (LOCK_WAIT_MS, 10 s) after the download of about a second
    assert.ok(ms >= 9000 && ms < 20_000, `the update took ${ms} ms`);
    assert.ok(installed().equals(before), 'the installed file was touched');
    assert.deepEqual(names(), inData('a-first.txt', partOf(NEXT)));
    assert.equal(fs.statSync(path.join(data, partOf(NEXT))).size, NEXT.length);
    assert.deepEqual(ranges(), [null]);

    // Retry: the part is kept, and the update moves it without another request
    await verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.deepEqual(changes(), ['changed Data\\patch-9.mpq']);
    assert.equal(fs.statSync(path.join(data, partOf(NEXT))).size, NEXT.length);
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.deepEqual(ranges(), [null]);
    assert.ok(installed().equals(NEXT));
    assert.deepEqual(names(), inData('a-first.txt'));
  },
};

let failed = 0;
let skipped = 0;
for (const [name, run] of Object.entries(steps)) {
  try {
    const result = await run();
    if (result === SKIP) skipped++;
    console.log(`${result === SKIP ? 'skip' : 'ok  '}  ${name}${result === SKIP ? ' (needs Windows)' : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n      ')}`);
  }
}
await host.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed) console.log(`\nthe launcher's log:\n  ${logs.join('\n  ')}`);
const total = Object.keys(steps).length;
console.log(failed ? `\n${failed} of ${total} FAILED` : `\nall ${total - skipped} passed${skipped ? ` (${skipped} skipped: they need Windows)` : ''}`);
process.exit(failed ? 1 : 0);
