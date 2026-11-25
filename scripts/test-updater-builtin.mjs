// The client updater (src/main/modules/updater.ts, bundled as in test-updater-run.mjs) takes a client from the loose
// Bot Manager to the one built into the game (website/scripts/addon-builtin.mjs, 2026-11-12): Data/patch-K.mpq and
// Data/patch-J.mpq are new, and the addon folder's manifest entry is an EXACT folder (no allowExtra) holding only
// SoloShellBotManager.pub - the loose addon's files go, and the client must be up to date afterwards, or Play would be
// held behind an update. This works with launcher 1.2.22 as well (UPDATER_TS= an older updater.ts).
//
// Then the two faults of `del` entries, fixed in launcher 1.2.23: a `del` whose file is gone stayed in the list of
// changes - a 0 B update for ever, and Play refused to start; and a `del` of a folder that is a git working copy
// deleted it.
//
//   node scripts/test-updater-builtin.mjs
//   UPDATER_TS=<path> node scripts/test-updater-builtin.mjs     another updater.ts (e.g. an older one, beside it)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startHost } from './fake-pack-host.mjs';
import { testKeys } from './test-keys.mjs';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(import.meta.url)('esbuild');
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex').toUpperCase();
const entry = (name, body) => ({ type: 'file', name, hash: sha1(body), size: body.length });
const dir = (name, files) => ({ type: 'dir', name, files, tags: ['allowExtra'] });
const exact = (name, files) => ({ type: 'dir', name, files });

const API = '/api/launcher/file/1.18.1';
const K = Buffer.from('code archive');
const J = Buffer.from('art archive');
const PUB = Buffer.from('SoloShellBot Manager: built into the game.\r\n');
/** entries of the client root and of Interface\AddOns in the later steps (`del`s) */
let rootDels = [];
let addonDels = [];
let build = 1;
const manifest = () => ({
  build,
  root: dir('', [
    dir('Data', [entry('patch-J.mpq', J), entry('patch-K.mpq', K)]),
    dir('Interface', [dir('AddOns', [exact('SoloShellBotManager', [entry('SoloShellBotManager.pub', PUB)]), ...addonDels])]),
    ...rootDels,
  ]),
});
const keys = testKeys();
const host = await startHost({
  [`${API}/manifest.json`]: { json: manifest },
  [`${API}/manifest.json.sig`]: { json: () => JSON.parse(keys.sign(JSON.stringify(manifest()))) },
  [`${API}/Data/patch-K.mpq`]: { body: K },
  [`${API}/Data/patch-J.mpq`]: { body: J },
  [`${API}/Interface/AddOns/SoloShellBotManager/SoloShellBotManager.pub`]: { body: PUB },
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-updater-builtin-'));
const client = path.join(root, 'client');
const addons = path.join(client, 'Interface', 'AddOns');
const addon = path.join(addons, 'SoloShellBotManager');
// a client with the loose addon from before, and a player's note in its folder
fs.mkdirSync(path.join(addon, 'Icons'), { recursive: true });
fs.mkdirSync(path.join(client, 'Data'), { recursive: true });
fs.writeFileSync(path.join(addon, 'SoloShellBotManager.toc'), '## the loose toc\r\nCore.lua\r\n');
fs.writeFileSync(path.join(addon, 'Bindings.xml'), '<Bindings>old</Bindings>');
fs.writeFileSync(path.join(addon, 'Core.lua'), '-- old code');
fs.writeFileSync(path.join(addon, 'MyNotes.txt'), 'a player file');
fs.writeFileSync(path.join(addon, 'Icons', 'logo.tga'), 'old logo');

const logs = [];
const say = level => (...a) => logs.push(`${level}: ${a.map(x => (x instanceof Error ? x.message : String(x))).join(' ')}`);
globalThis.__log = { log: say('log'), warn: say('warn'), error: say('error') };
globalThis.__prefs = { data: { clientDir: client, version: '1.18.1' }, userDataDir: path.join(root, 'userData'), update(c) { Object.assign(this.data, c); return this.data; } };
fs.mkdirSync(globalThis.__prefs.userDataDir);
console.error = say('console');

const stubs = {
  electron: `export const app = { getPath: () => 'C:\\\\nowhere\\\\launcher.exe' };`,
  'electron-log/main': `export default globalThis.__log;`,
  './exePatches': `export const patchExecutable = async () => 'patched';`,
  './preferences': `export default globalThis.__prefs;`,
  './releaseKeys': keys.stub,
};
const out = path.join(root, 'updater.bundle.cjs');
await esbuild.build({
  entryPoints: [process.env.UPDATER_TS ? path.resolve(process.env.UPDATER_TS) : path.join(launcher, 'src/main/modules/updater.ts')],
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
const changes = () => (Updater.status.files ?? []).map(f => `${f.change} ${f.path}`).sort();
const verify = async () => {
  await Updater.verify();
  if (Updater.status.state === 'gameRunning') {
    console.log('WoW is running on this computer: the updater refuses to work. Close it and run the test again.');
    await host.close();
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(2);
  }
};
const A = p => path.join('Interface', 'AddOns', 'SoloShellBotManager', p);

const steps = {
  'verify: the two archives and the .pub are new; the loose addon\'s files and the note go': async () => {
    await verify();
    assert.equal(Updater.status.state, 'updateAvailable', Updater.status.message);
    assert.deepEqual(changes(), [
      `new ${A('SoloShellBotManager.pub')}`,
      `removed ${A('Bindings.xml')}`,
      `removed ${A('Core.lua')}`,
      `removed ${A('Icons')}`,
      `removed ${A('MyNotes.txt')}`,
      `removed ${A('SoloShellBotManager.toc')}`,
      'new Data\\patch-J.mpq',
      'new Data\\patch-K.mpq',
    ].sort());
  },
  'update: the folder holds only the .pub, and the client is up to date': async () => {
    await Updater.update();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
    assert.deepEqual(fs.readdirSync(addon), ['SoloShellBotManager.pub']);
    assert.ok(fs.readFileSync(path.join(client, 'Data', 'patch-K.mpq')).equals(K));
    assert.ok(fs.readFileSync(path.join(client, 'Data', 'patch-J.mpq')).equals(J));
    await verify();
    assert.equal(Updater.status.state, 'upToDate', Updater.status.message);
  },
  'a `del` is a change only while its file is there: up to date once it is gone': async () => {
    fs.writeFileSync(path.join(client, 'old.txt'), 'old');
    rootDels = [{ type: 'del', name: 'old.txt' }];
    build = 3;
    await verify();
    assert.deepEqual(changes(), ['removed old.txt']);
    await Updater.update();
    assert.ok(!fs.existsSync(path.join(client, 'old.txt')));
    await verify();
    assert.equal(Updater.status.state, 'upToDate', `${Updater.status.state} ${Updater.status.message}`);
  },
  'a `del` of a folder that is a git working copy leaves it alone': async () => {
    const dev = path.join(addons, 'DevAddon');
    fs.mkdirSync(path.join(dev, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dev, 'DevAddon.lua'), '-- work');
    addonDels = [{ type: 'del', name: 'DevAddon' }];
    build = 4;
    await verify();
    assert.equal(Updater.status.state, 'upToDate', changes().join('\n'));
    assert.ok(fs.existsSync(path.join(dev, 'DevAddon.lua')));
  },
};

let failed = 0;
for (const [name, step] of Object.entries(steps)) {
  try {
    await step();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
  }
}
await host.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed) console.log(logs.slice(-15).join('\n'));
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
