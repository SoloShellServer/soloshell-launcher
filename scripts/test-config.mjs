// Runs patchConfig (src/main/modules/configWtf.ts) outside Electron on throwaway client folders:
// what the launcher writes into WTF\Config.wtf at every Play. As of 1.2.4 the display mode is the
// client's own business (its Options window on the login screen, on character select and in the
// game menu): gxWindow/gxMaximize are start values, and only the Game settings switch
// "Always start in a maximized window" writes them over the player's choice.
//
// Also here: the render distance (src/common/renderDistance.ts). The game
// gets the player's value held inside a limit that depends on the HD pack, its Ultra textures,
// DXVK and on Large Address Aware, in Config.wtf and as the limit in WoW.exe, and the settings
// keep the player's own value.
//
//   node scripts/test-config.mjs
//
// configWtf.ts and exePatches.ts import Electron, so they are bundled with the esbuild that
// comes with electron-vite (into a temp folder, nothing is written into the project): Electron's
// screen, the log, the preferences, the update server, the game-process check and the server
// address are stubs, everything else is the launcher's own code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-config-'));
globalThis.__prefs = { data: {} };

const stubs = {
  electron: `export const screen = { getPrimaryDisplay: () => ({ bounds: { width: 2560, height: 1440 }, colorDepth: 24 }) };`,
  'electron-log/main': `export default { log() {}, warn() {}, error() {} };`,
  './preferences': `export default globalThis.__prefs;`,
  './clientFiles': `export const fetchClientFile = async () => { throw new Error('no server in this test'); };`,
  './clientManifest': `export const fetchManifest = async () => ({ ok: false });`,
  './gameProcess': `export const isGameRunning = async () => false;`,
  '~main/server': `export const REALM_LIST = '127.0.0.1';`,
};
const out = path.join(root, 'patcher.bundle.cjs');
await esbuild.build({
  stdin: {
    contents: `export * from './src/main/modules/exePatches.ts'; export * from './src/main/modules/configWtf.ts';`,
    resolveDir: launcher,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'error',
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
const { patchConfig, patchExecutable, alignFarClipLimit } = require(out);

// the shared rules and the settings schema, as the launcher's own code (no Electron in them)
const commonOut = path.join(root, 'common.bundle.cjs');
await esbuild.build({
  stdin: {
    contents: `export * from './src/common/renderDistance.ts'; export * from './src/common/schemas.ts';`,
    resolveDir: launcher,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: commonOut,
  logLevel: 'error',
});
const { FAR_CLIP, HORIZON, farClipCap, effectiveFarClip, horizonFarClip, isHdPackOn, isUltraOn, isDxvkOn, ConfigWtfSchema, PreferencesSchema } = require(commonOut);

const FAR_CLIP_OFFSET = 0x40fed8;
const HORIZON_LIMIT_OFFSET = 0x410224;
/**
 * The game's own check of horizonfarclip (WoW.exe, VA 0x689250) in its single-precision floats:
 * from render distance + 528 up to the limit in the exe. And what the horizon pass needs from the
 * result to build its projection at all (VA 0x5c3cc0): near (render distance - 33) below far.
 */
const gameTakesHorizon = (farClip, value, limit) =>
  Math.fround(value) >= Math.fround(Math.fround(farClip) + 528) && Math.fround(value) <= Math.fround(limit);
const horizonPassDraws = (farClip, horizon) => Math.fround(Math.fround(farClip) - 33) < Math.fround(horizon);
/** A client folder with a stand-in WoW.exe of the real size (all zeros) and these Game settings. */
function clientWithExe(config) {
  const client = path.join(root, `client${++folders}`);
  fs.mkdirSync(client);
  fs.writeFileSync(path.join(client, 'WoW.exe'), Buffer.alloc(4907008));
  globalThis.__prefs.data = { clientDir: client, config };
  const exe = path.join(client, 'WoW.exe');
  return {
    exe,
    limit: () => fs.readFileSync(exe).readFloatLE(FAR_CLIP_OFFSET),
    horizon: () => fs.readFileSync(exe).readFloatLE(HORIZON_LIMIT_OFFSET),
  };
}

let folders = 0;
/**
 * One Play: a client folder with this Config.wtf (null = a fresh install), these Game settings,
 * and whether the HD pack is on ({ hd: true }).
 */
async function play(configWtf, config = {}, account, state) {
  const client = path.join(root, `client${++folders}`);
  const file = path.join(client, 'WTF', 'Config.wtf');
  fs.mkdirSync(client);
  if (configWtf !== null) {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, configWtf.map(([k, v]) => `SET ${k} "${v}"`).join('\n'));
  }
  globalThis.__prefs.data = { clientDir: client, config };
  await patchConfig(account, state);
  const written = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^SET (\w+) "(.*)"$/.exec(line);
    assert.ok(m, `not a SET line: ${line}`);
    assert.ok(!(m[1] in written), `${m[1]} written twice`);
    written[m[1]] = m[2];
  }
  return { written, again: acc => ((globalThis.__prefs.data = { clientDir: client, config }), patchConfig(acc).then(() => fs.readFileSync(file, 'utf8'))) };
}

const steps = {
  'a fresh install starts in a maximized window at the desktop resolution': async () => {
    const { written } = await play(null);
    assert.equal(written.gxWindow, '1');
    assert.equal(written.gxMaximize, '1');
    assert.equal(written.gxResolution, '2560x1440');
    assert.equal(written.realmList, '127.0.0.1');
    assert.equal(written.realmName, 'SoloShell');
  },
  'fullscreen chosen in the game stays': async () => {
    const { written } = await play([['gxWindow', '0'], ['gxMaximize', '0'], ['gxResolution', '1920x1080'], ['gxRefresh', '75']]);
    assert.equal(written.gxWindow, '0');
    assert.equal(written.gxMaximize, '0');
    assert.equal(written.gxResolution, '1920x1080');
    assert.equal(written.gxRefresh, '75');
  },
  // the client leaves a value out of Config.wtf when it is its default (window: yes)
  'a plain window chosen in the game stays': async () => {
    const { written } = await play([['gxMaximize', '0'], ['gxResolution', '1280x720']]);
    assert.equal(written.gxWindow, '1');
    assert.equal(written.gxMaximize, '0');
    assert.equal(written.gxResolution, '1280x720');
  },
  'the Game settings switch puts the maximized window back, and only that': async () => {
    const { written } = await play([['gxWindow', '0'], ['gxMaximize', '0'], ['gxResolution', '1920x1080'], ['MasterVolume', '0.3']], { forceWindowed: true });
    assert.equal(written.gxWindow, '1');
    assert.equal(written.gxMaximize, '1');
    assert.equal(written.gxResolution, '1920x1080');
    assert.equal(written.MasterVolume, '0.3');
  },
  'what the launcher itself needs is still written every time': async () => {
    const { written } = await play([['gxCursor', '0'], ['hwDetect', '1'], ['M2UseShaders', '0'], ['checkAddonVersion', '1'], ['realmList', 'elsewhere'], ['farClip', '300']], { farClip: 1000, cameraDistance: 80 });
    assert.equal(written.gxCursor, '1');
    assert.equal(written.hwDetect, '0');
    assert.equal(written.M2UseShaders, '1');
    assert.equal(written.checkAddonVersion, '0');
    assert.equal(written.realmList, '127.0.0.1');
    assert.equal(written.farClip, '1000');
    assert.equal(written.CameraDistanceMax, '80');
  },
  'the sign-in ticket goes in once and is dropped by the next write': async () => {
    const { written, again } = await play([['accountName', 'OLD']], {}, { name: 'TESTER', ticket: 'ABCDEFGHIJKLMNOP' });
    assert.equal(written.accountName, 'TESTER ABCDEFGHIJKLMNOP');
    assert.match(await again(), /^SET accountName "TESTER"$/m);
  },

  // ---- render distance ----
  'the limits are 2500, 1250 with the HD pack and 777 without Large Address Aware': async () => {
    assert.deepEqual([FAR_CLIP.max, FAR_CLIP.maxHd, FAR_CLIP.maxNoLargeAddress, FAR_CLIP.vanilla], [2500, 1250, 777, 777]);
    assert.equal(farClipCap({ hd: false, largeAddress: true }), 2500);
    assert.equal(farClipCap({ hd: true, largeAddress: true }), 1250);
    assert.equal(farClipCap({ hd: false, largeAddress: false }), 777);
    assert.equal(farClipCap({ hd: true, largeAddress: false }), 777);
    assert.equal(effectiveFarClip(2000, 1250), 1250);
    assert.equal(effectiveFarClip(1000, 1250), 1000);
    assert.equal(effectiveFarClip(50, 1250), 100);
    assert.equal(effectiveFarClip(null, 2500), 777);
    assert.equal(effectiveFarClip(undefined, 2500), 777);
  },
  'the HD pack counts as on when it is chosen or in the game folder': async () => {
    assert.equal(isHdPackOn(undefined), false);
    assert.equal(isHdPackOn({ state: 'absent' }), false);
    assert.equal(isHdPackOn({ state: 'ready', wish: false }), false);
    assert.equal(isHdPackOn({ state: 'incomplete', wish: true }), true); // still downloading
    assert.equal(isHdPackOn({ state: 'on' }), true); // in the folder, the switch never used
    assert.equal(isHdPackOn({ state: 'on', wish: false }), true); // switched off while the game ran
  },
  'the settings bring a 10000 from an older launcher down to 2500 and keep the rest': async () => {
    assert.equal(ConfigWtfSchema.parse({ farClip: 10000 }).farClip, 2500);
    assert.equal(ConfigWtfSchema.parse({ farClip: 2000 }).farClip, 2000);
    assert.equal(ConfigWtfSchema.parse({ farClip: '1500' }).farClip, 1500);
    assert.equal(ConfigWtfSchema.parse({ farClip: 50 }).farClip, 100);
    assert.equal(ConfigWtfSchema.parse({}).farClip, 777);
    assert.equal(ConfigWtfSchema.parse({ farClip: '' }).farClip, 777);
    // a whole settings file: nothing else is lost, and the HD pack's switch does not lower what is kept
    const prefs = PreferencesSchema.parse({ clientDir: 'C:\\Game', packs: { hd: true }, config: { farClip: 10000, cameraDistance: 100, largeAddress: true } });
    assert.equal(prefs.config.farClip, 2500);
    assert.equal(prefs.config.cameraDistance, 100);
    assert.equal(prefs.clientDir, 'C:\\Game');
    assert.deepEqual(prefs.packs, { hd: true });
  },
  'without the HD pack the game gets the player\'s value, at most 2500': async () => {
    assert.equal((await play(null, { farClip: 2000 })).written.farClip, '2000');
    assert.equal((await play(null, { farClip: 2500 })).written.farClip, '2500');
    assert.equal((await play([['farClip', '10000']], { farClip: 10000 })).written.farClip, '2500');
    assert.equal((await play(null, { farClip: 2000 }, undefined, { hd: false })).written.farClip, '2000');
  },
  'with the HD pack on the game gets at most 1250, and a value that fits stays': async () => {
    assert.equal((await play(null, { farClip: 2000 }, undefined, { hd: true })).written.farClip, '1250');
    assert.equal((await play(null, { farClip: 1250 }, undefined, { hd: true })).written.farClip, '1250');
    assert.equal((await play(null, { farClip: 1000 }, undefined, { hd: true })).written.farClip, '1000');
    assert.equal((await play(null, { farClip: 777 }, undefined, { hd: true })).written.farClip, '777');
  },
  'the player\'s value is kept in the settings and comes back when the pack is off again': async () => {
    const config = { farClip: 2000 };
    assert.equal((await play(null, config, undefined, { hd: true })).written.farClip, '1250');
    assert.equal(config.farClip, 2000);
    assert.equal(globalThis.__prefs.data.config.farClip, 2000);
    assert.equal((await play(null, config, undefined, { hd: false })).written.farClip, '2000');
  },
  'without Large Address Aware the game gets at most 777, pack or not': async () => {
    assert.equal((await play(null, { farClip: 2000, largeAddress: false })).written.farClip, '777');
    assert.equal((await play(null, { farClip: 2000, largeAddress: false }, undefined, { hd: true })).written.farClip, '777');
    assert.equal((await play(null, { farClip: 500, largeAddress: false })).written.farClip, '500');
    // a switch that was never saved counts as on, as the exe patch treats it
    assert.equal((await play(null, { farClip: 2000, largeAddress: null })).written.farClip, '2000');
  },
  'WoW.exe gets the same held value as its limit': async () => {
    let c = clientWithExe({ farClip: 2000 });
    assert.equal(await patchExecutable({ hd: true }), 'patched');
    assert.equal(c.limit(), 1250);
    c = clientWithExe({ farClip: 2000 });
    assert.equal(await patchExecutable(), 'patched');
    assert.equal(c.limit(), 2000);
    c = clientWithExe({ farClip: 10000 });
    assert.equal(await patchExecutable({ hd: false }), 'patched');
    assert.equal(c.limit(), 2500);
    c = clientWithExe({ farClip: 2000, largeAddress: false });
    assert.equal(await patchExecutable({ hd: false }), 'patched');
    assert.equal(c.limit(), 777);
    // and the Large Address Aware bit itself is off there, on in the others
    assert.equal(fs.readFileSync(c.exe).readUInt16LE(0x126) & 0x20, 0);
  },
  'Play brings the limit in WoW.exe in line with the pack\'s switch, and only writes when it differs': async () => {
    const c = clientWithExe({ farClip: 2000 });
    await patchExecutable({ hd: false });
    assert.equal(c.limit(), 2000);
    // the pack was switched on: the next Play lowers the limit (and says that it wrote, which
    // is what makes the Mods tab write Config.wtf after one of its switches)
    assert.equal(await alignFarClipLimit({ hd: true }), true);
    assert.equal(c.limit(), 1250);
    // nothing has changed since: the exe is left alone
    const old = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(c.exe, old, old);
    assert.equal(await alignFarClipLimit({ hd: true }), false);
    assert.equal(fs.statSync(c.exe).mtimeMs, old.getTime());
    // the pack was switched off: the player's own value is the limit again
    await alignFarClipLimit({ hd: false });
    assert.equal(c.limit(), 2000);
    assert.notEqual(fs.statSync(c.exe).mtimeMs, old.getTime());
  },
  // ---- the HD pack's variants (Ultra 1000, HD with DXVK 2000) ----
  'the HD pack holds 1000 with its Ultra textures and 2000 while DXVK is on, standard or Ultra': async () => {
    assert.deepEqual([FAR_CLIP.maxHdUltra, FAR_CLIP.maxHdDxvk], [1000, 2000]);
    const cap = (hd, ultra, dxvk, largeAddress = true) => farClipCap({ hd, ultra, dxvk, largeAddress });
    assert.equal(cap(true, false, false), 1250);
    assert.equal(cap(true, true, false), 1000);
    assert.equal(cap(true, false, true), 2000);
    assert.equal(cap(true, true, true), 2000);
    // neither of them means anything without the pack: DXVK saves next to nothing there
    assert.equal(cap(false, false, true), 2500);
    assert.equal(cap(false, true, false), 2500);
    assert.equal(cap(false, true, true), 2500);
    // and Large Address Aware off holds 777 whatever else is on
    for (const hd of [false, true]) for (const ultra of [false, true]) for (const dxvk of [false, true])
      assert.equal(cap(hd, ultra, dxvk, false), 777);
    // a state that names neither is the pack as before
    assert.equal(farClipCap({ hd: true, largeAddress: true }), 1250);
  },
  'Ultra counts when it is picked or in the game folder, and only while the pack is on': async () => {
    const pack = (over, textures) => ({ state: 'on', wish: true, ...over, modules: [
      { id: 'characters', value: 'on', blockedBy: [], values: [{ id: 'on', active: true }] },
      { id: 'textures', value: 'standard', blockedBy: [], values: [{ id: 'standard', active: true }, { id: 'ultra', active: false }], ...textures },
    ] });
    assert.equal(isUltraOn(undefined), false);
    assert.equal(isUltraOn({ state: 'on', modules: [] }), false); // a pack in one piece
    assert.equal(isUltraOn(pack()), false);
    assert.equal(isUltraOn(pack({}, { value: 'ultra' })), true); // picked, still on its way
    assert.equal(isUltraOn(pack({ state: 'incomplete' }, { value: 'ultra' })), true);
    // picked, but a part it needs is off: the game does not load it
    assert.equal(isUltraOn(pack({}, { value: 'ultra', blockedBy: ['Characters & NPCs'] })), false);
    assert.equal(isUltraOn(pack({}, { value: 'off' })), false);
    // standard is picked and Ultra is in Data all the same
    assert.equal(isUltraOn(pack({}, { values: [{ id: 'standard', active: false }, { id: 'ultra', active: true }] })), true);
    // the pack is off: a pick that is still stored counts for nothing
    assert.equal(isUltraOn(pack({ state: 'ready', wish: false }, { value: 'ultra' })), false);
    assert.equal(isUltraOn(pack({ state: 'absent', wish: undefined }, { value: 'ultra' })), false);
  },
  'DXVK counts only while its file is next to WoW.exe and it is not switched off': async () => {
    assert.equal(isDxvkOn(undefined), false);
    assert.equal(isDxvkOn({ state: 'on', wish: true }), true);
    assert.equal(isDxvkOn({ state: 'on' }), true); // put there by hand, the switch never used
    assert.equal(isDxvkOn({ state: 'ready', wish: true }), false); // chosen while the game runs, or still being fetched
    assert.equal(isDxvkOn({ state: 'absent', wish: true }), false);
    assert.equal(isDxvkOn({ state: 'on', wish: false }), false); // switched off while the game runs
  },
  'the game gets the variant\'s limit in Config.wtf and in WoW.exe, and the player\'s value stays': async () => {
    const config = { farClip: 2500 };
    const written = async state => (await play(null, config, undefined, state)).written.farClip;
    assert.equal(await written({ hd: true, ultra: true }), '1000');
    assert.equal(await written({ hd: true, dxvk: true }), '2000');
    assert.equal(await written({ hd: true, ultra: true, dxvk: true }), '2000');
    assert.equal(await written({ hd: false, ultra: true, dxvk: true }), '2500');
    assert.equal(await written({ hd: true }), '1250');
    assert.equal(config.farClip, 2500);
    // a value that fits stays what it is
    assert.equal((await play(null, { farClip: 900 }, undefined, { hd: true, ultra: true })).written.farClip, '900');
    assert.equal((await play(null, { farClip: 1800 }, undefined, { hd: true, dxvk: true })).written.farClip, '1800');
    assert.equal((await play(null, { farClip: 1800, largeAddress: false }, undefined, { hd: true, dxvk: true })).written.farClip, '777');
    const c = clientWithExe({ farClip: 2500 });
    assert.equal(await patchExecutable({ hd: true, ultra: true }), 'patched');
    assert.equal(c.limit(), 1000);
    assert.equal(await patchExecutable({ hd: true, ultra: true, dxvk: true }), 'patched');
    assert.equal(c.limit(), 2000);
  },
  'Play follows DXVK and the textures: off again means the lower limit again': async () => {
    const c = clientWithExe({ farClip: 2500 });
    await patchExecutable({ hd: true, dxvk: true });
    assert.equal(c.limit(), 2000);
    // DXVK was switched off (or its file is gone): back to the pack's own limit
    await alignFarClipLimit({ hd: true, dxvk: false });
    assert.equal(c.limit(), 1250);
    // Ultra picked on top
    await alignFarClipLimit({ hd: true, ultra: true });
    assert.equal(c.limit(), 1000);
    // DXVK back on with Ultra
    await alignFarClipLimit({ hd: true, ultra: true, dxvk: true });
    assert.equal(c.limit(), 2000);
    const old = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(c.exe, old, old);
    await alignFarClipLimit({ hd: true, ultra: false, dxvk: true });
    assert.equal(fs.statSync(c.exe).mtimeMs, old.getTime()); // same limit: the exe is left alone
    // the pack off: the player's own value, DXVK or not
    await alignFarClipLimit({ hd: false, dxvk: true });
    assert.equal(c.limit(), 2500);
  },
  'a client that was never patched and sits at the default is not touched by Play': async () => {
    const c = clientWithExe({ farClip: 777 });
    const zeros = Buffer.alloc(4907008);
    zeros.writeFloatLE(777, FAR_CLIP_OFFSET);
    zeros.writeFloatLE(2112, HORIZON_LIMIT_OFFSET);
    fs.writeFileSync(c.exe, zeros);
    const old = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(c.exe, old, old);
    await alignFarClipLimit({ hd: true });
    await alignFarClipLimit({ hd: false });
    await alignFarClipLimit({ hd: true, ultra: true });
    await alignFarClipLimit({ hd: true, dxvk: true });
    assert.equal(fs.statSync(c.exe).mtimeMs, old.getTime());
    assert.ok(!fs.existsSync(`${c.exe}.orig`));
  },
  // ---- the horizon (reported on 2026-10-09: stripes across the sky at render distance 2000) ----
  'the unchanged game refuses its own horizon default above a render distance of 1584': async () => {
    assert.deepEqual([HORIZON.vanilla, HORIZON.beyond], [2112, 528]);
    assert.equal(gameTakesHorizon(777, 2112, 2112), true);
    assert.equal(gameTakesHorizon(1250, 2112, 2112), true);
    assert.equal(gameTakesHorizon(1584, 2112, 2112), true);
    assert.equal(gameTakesHorizon(1585, 2112, 2112), false);
    assert.equal(gameTakesHorizon(2000, 2112, 2112), false);
    // and no other value passes there either: the range is empty
    assert.equal(gameTakesHorizon(2000, 2528, 2112), false);
    // refused means the value stays 0, and with that the pass has no projection
    assert.equal(horizonPassDraws(2000, 0), false);
  },
  'the horizon is the game\'s default while that fits, else the least its check takes': async () => {
    assert.equal(horizonFarClip(100), 2112);
    assert.equal(horizonFarClip(777), 2112);
    assert.equal(horizonFarClip(1250), 2112);
    assert.equal(horizonFarClip(1584), 2112);
    assert.equal(horizonFarClip(1585), 2113);
    assert.equal(horizonFarClip(2000), 2528);
    assert.equal(horizonFarClip(2500), 3028);
    // every render distance the launcher can hand out, and odd ones a settings file may hold:
    // the game takes the value with the exe's limit at the same number, and the pass draws
    for (let farClip = FAR_CLIP.min; farClip <= FAR_CLIP.max; farClip += 0.25) {
      const horizon = horizonFarClip(farClip);
      assert.ok(gameTakesHorizon(farClip, horizon, horizon), `refused at ${farClip}`);
      assert.ok(horizonPassDraws(farClip, horizon), `no projection at ${farClip}`);
    }
  },
  'Config.wtf gets the horizon with the render distance, over a line the game saved': async () => {
    assert.equal((await play(null, { farClip: 2000 })).written.horizonfarclip, '2528');
    assert.equal((await play(null, { farClip: 2500 })).written.horizonfarclip, '3028');
    assert.equal((await play(null, { farClip: 777 })).written.horizonfarclip, '2112');
    assert.equal((await play(null, {})).written.horizonfarclip, '2112');
    // the held render distance counts, not the player's wish
    assert.equal((await play(null, { farClip: 2000 }, undefined, { hd: true })).written.horizonfarclip, '2112');
    assert.equal((await play(null, { farClip: 2500 }, undefined, { hd: true, dxvk: true })).written.horizonfarclip, '2528');
    // "/console horizonfarclip 2112" is saved by the game under this name: replaced, written once
    const { written } = await play([['farClip', '2000'], ['horizonfarclip', '2112']], { farClip: 2000 });
    assert.equal(written.horizonfarclip, '2528');
    assert.equal(written.farClip, '2000');
  },
  'WoW.exe takes that horizon: the upper end of its check is the same number': async () => {
    let c = clientWithExe({ farClip: 2000 });
    assert.equal(await patchExecutable(), 'patched');
    assert.deepEqual([c.limit(), c.horizon()], [2000, 2528]);
    assert.ok(gameTakesHorizon(c.limit(), 2528, c.horizon()));
    c = clientWithExe({ farClip: 2500 });
    assert.equal(await patchExecutable({ hd: false }), 'patched');
    assert.deepEqual([c.limit(), c.horizon()], [2500, 3028]);
    // inside the game's own range nothing moves
    c = clientWithExe({ farClip: 2000 });
    assert.equal(await patchExecutable({ hd: true }), 'patched');
    assert.deepEqual([c.limit(), c.horizon()], [1250, 2112]);
    c = clientWithExe({ farClip: 2000 });
    assert.equal(await patchExecutable({ hd: true, dxvk: true }), 'patched');
    assert.deepEqual([c.limit(), c.horizon()], [2000, 2528]);
  },
  'Play repairs an exe that an older launcher patched: same render distance, horizon still 2112': async () => {
    const c = clientWithExe({ farClip: 2000 });
    await patchExecutable({ hd: true, dxvk: true });
    const exe = fs.readFileSync(c.exe);
    exe.writeFloatLE(2112, HORIZON_LIMIT_OFFSET);
    fs.writeFileSync(c.exe, exe);
    assert.equal(await alignFarClipLimit({ hd: true, dxvk: true }), true);
    assert.deepEqual([c.limit(), c.horizon()], [2000, 2528]);
    const old = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(c.exe, old, old);
    assert.equal(await alignFarClipLimit({ hd: true, dxvk: true }), false);
    assert.equal(fs.statSync(c.exe).mtimeMs, old.getTime());
  },
};

let failed = 0;
for (const [name, run] of Object.entries(steps)) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n      ')}`);
  }
}
fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${Object.keys(steps).length} FAILED` : `\nall ${Object.keys(steps).length} passed`);
process.exit(failed ? 1 : 0);
