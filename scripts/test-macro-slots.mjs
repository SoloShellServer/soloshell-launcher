// Checks the Game settings switch "More character macros" (src/main/modules/macroSlots.ts)
// against the WoW.exe of the player download, without Electron and without touching that file.
//
//   node --experimental-strip-types scripts/test-macro-slots.mjs [--exe <file>] [--write <file>]
//
// --exe takes an unchanged WoW.exe other than the download's.
// --write puts the exe with the switch on into <file>, for a bench client
// (website/client-overlay/tests/bench-macros/install.py --exe <file>): only a real client shows what
// the edits do inside the game.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MACRO_SLOTS, backupName, countMacros, macroSlotEdits, parkMacros, parkedName, readMacros, unparkMacros } from '../src/main/modules/macroSlots.ts';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const download = path.resolve(launcher, '../website/downloads/client/WoW.exe');
const exeFile = option('--exe') ? path.resolve(option('--exe')) : download;
const pristine = fs.readFileSync(exeFile);
const apply = (buffer, edits) => {
  const out = Buffer.from(buffer);
  for (const [offset, bytes] of edits) Buffer.from(bytes).copy(out, offset);
  return out;
};
const fileOf = (va) => (va >= 0xd06000 ? va - 0xd06000 + 0x48e000 : va - 0x400000);

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log('ok  ', name);
};

const edits = macroSlotEdits(pristine);

test('the limits: 18 account macros, and no more than 127 places in all', () => {
  assert.equal(MACRO_SLOTS.account, 18);
  assert.ok(MACRO_SLOTS.character > 18 && MACRO_SLOTS.account + MACRO_SLOTS.character <= 127);
});

test("the download's WoW.exe is the one the edits were made for", () => {
  assert.ok(edits, 'macroSlotEdits found bytes other than those of the unchanged client');
  assert.equal(edits.on.length, edits.off.length);
});

test('off is the unchanged exe, on and off again gives it back byte for byte', () => {
  assert.ok(apply(pristine, edits.off).equals(pristine));
  const on = apply(pristine, edits.on);
  assert.ok(!on.equals(pristine));
  assert.ok(apply(on, edits.off).equals(pristine));
});

test('no edit overlaps another, and none leaves the file', () => {
  const spans = edits.on.map(([offset, bytes]) => [offset, offset + bytes.length]).sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < spans.length; i++) {
    assert.ok(spans[i][1] <= pristine.length);
    if (i) assert.ok(spans[i - 1][1] <= spans[i][0], `overlap at file offset 0x${spans[i][0].toString(16)}`);
  }
});

test('none of it is where another launcher tweak or the download writes', () => {
  // exePatches.ts: file offsets of the other tweaks; client-overlay.mjs: the glue table in .tdata
  const others = [
    [0x126, 2], [0x40fed8, 4], [0x4089b4, 4], [0x467958, 4], [0x3a4869, 1], [0x0c1ecf, 1], [0x0c2b25, 1],
    [0x40c448, 4], [0x4089a4, 4], [0x02ccd0, 67], [0x02d326, 5], [0x02d334, 6], [0x355d15, 21], [0x355ddc, 30],
    [fileOf(0xd06000), 0x978],
  ];
  for (const [offset, bytes] of edits.on)
    for (const [start, length] of others)
      assert.ok(offset + bytes.length <= start || start + length <= offset, `collision at file offset 0x${offset.toString(16)}`);
});

test('an exe that is neither the unchanged one nor ours is refused as a whole', () => {
  assert.equal(edits.state, 'off');
  const other = Buffer.from(pristine);
  other[fileOf(0x4f103f)] ^= 0xff;
  assert.equal(macroSlotEdits(other), undefined);
  // a template copied from an exe with the switch on is recognized as such, and can be switched off
  const on = apply(pristine, edits.on);
  assert.equal(macroSlotEdits(on).state, 'on');
  assert.ok(apply(on, macroSlotEdits(on).off).equals(pristine));
  // half of it is neither
  const half = Buffer.from(on);
  Buffer.from(edits.off[0][1]).copy(half, edits.off[0][0]);
  assert.equal(macroSlotEdits(half), undefined);
});

test('the changed exe: bounds, limits and jumps are what the comments in macroSlots.ts say', () => {
  const on = apply(pristine, edits.on);
  const total = MACRO_SLOTS.account + MACRO_SLOTS.character;
  const table = 0xd06a00;
  // every use of the table points into .tdata, and the old address is gone from the macro code
  const code = on.subarray(fileOf(0x4effe0), fileOf(0x4f1bb0));
  const old = Buffer.alloc(4);
  old.writeUInt32LE(0xbdcc60);
  assert.equal(code.indexOf(old), -1, 'a use of the old table is left');
  for (const va of [0x4f0ad7, 0x4f0d41, 0x4f0d5b, 0x4f0e4b, 0x4f0ebb, 0x4f0ec5, 0x4f0fb3])
    assert.equal(on.readUInt32LE(fileOf(va)), table);
  // the four bounds checks, the clear count and the sort buffer
  for (const va of [0x4f0e42, 0x4f0eb2, 0x4f0ece, 0x4f0fbc]) assert.equal(on[fileOf(va)], total);
  assert.equal(on.readUInt32LE(fileOf(0x4f0d3c)), total);
  assert.equal(on.readUInt32LE(fileOf(0x4f0d48)), 4 * MACRO_SLOTS.character);
  // the character's row still starts 18 places in: these two are not touched
  assert.ok(on.subarray(fileOf(0x4f0ad0), fileOf(0x4f0ad3)).equals(Buffer.from('8d04c0', 'hex')));
  assert.ok(on.subarray(fileOf(0x4f0de7), fileOf(0x4f0dea)).equals(Buffer.from('83c148', 'hex')));
  // the limits table: account, character, and 18 as the first "last limit"
  assert.deepEqual([0, 4, 8].map((i) => on.readUInt32LE(fileOf(0xd06980) + i)), [18, MACRO_SLOTS.character, 18]);
  // each jump out of the code lands on a piece in .tdata, and each piece that comes back lands
  // right after the instructions it stands in for
  const target = (va) => va + 5 + on.readInt32LE(fileOf(va) + 1);
  const pieces = [[0x4f1756, 10, null], [0x4f06ee, 10, 0x4f06f8], [0x4f103f, 10, 0x4f1049], [0x4f105c, 10, 0x4f1066], [0x4f16a0, 7, 0x4f16a7]];
  let expected = 0xd06990;
  for (const [from, length, resume] of pieces) {
    assert.equal(on[fileOf(from)], 0xe9);
    assert.equal(target(from), expected, `jump at 0x${from.toString(16)}`);
    assert.equal(from + length, resume ?? from + length);
    // the piece ends with jmp resume (or ret), and the next piece starts right after
    let end = expected;
    if (resume === null) {
      while (on[fileOf(end)] !== 0xc3) end++;
      end += 1;
    } else {
      while (!(on[fileOf(end)] === 0xe9 && target(end) === resume)) {
        end++;
        assert.ok(end < table, 'no jump back found');
      }
      end += 5;
    }
    expected = end;
  }
  assert.ok(expected <= table);
  // GetNumMacros pushes the character's limit as a double and calls lua_pushnumber
  const tail = fileOf(0xd06990);
  const number = Buffer.alloc(8);
  number.writeDoubleLE(MACRO_SLOTS.character);
  assert.equal(on[tail], 0x68);
  assert.ok(on.subarray(tail + 1, tail + 5).equals(number.subarray(4)));
  assert.equal(number.readUInt32LE(0), 0);
  assert.equal(0xd06990 + 9 + 5 + on.readInt32LE(tail + 10), 0x6f3810);
});

test('counting the macros of a macros-cache.txt', () => {
  assert.equal(countMacros(''), 0);
  assert.equal(countMacros('MACRO 16777217 "A" INV_MISC_QUESTIONMARK\n/say MACRO 5 \nEND\nMACRO 16777218 "B" X\nEND\n'), 2);
  assert.equal(countMacros('MACRO 1 "A" X\r\n/cast Frostbolt\r\nEND\r\n'), 1);
});

// ---- switching off and on again: no macro is lost (parkMacros / unparkMacros) ----
// A macro as the client writes it; `text` may have several lines.
const macro = (id, name, text = `/say ${name}`, eol = '\n') => `MACRO ${16777216 + id} "${name}" INV_MISC_QUESTIONMARK${eol}${text}${eol}END${eol}`;
const names = (file) => readMacros(file).map((m) => m.name);
const idsOf = (file) => readMacros(file).map((m) => m.id - 16777216);
/** A throwaway client with one account; returns the list file of a character (made on demand). */
function wtf() {
  const client = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-macros-'));
  const file = (character, name = 'macros-cache.txt') => {
    const dir = path.join(client, 'WTF', 'Account', 'TESTACC', 'SoloShell', character);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, name);
  };
  fs.mkdirSync(path.join(client, 'WTF', 'Account', 'TESTACC', 'SavedVariables'), { recursive: true });
  return { client, file, done: () => fs.rmSync(client, { recursive: true, force: true }) };
}
// 40 macros named M01..M40; their ids run the other way, so the newest (id 40) is M01
const forty = () => Array.from({ length: 40 }, (_, i) => macro(40 - i, `M${String(i + 1).padStart(2, '0')}`)).join('');

test('switch off: 18 stay, the others wait beside the list; on again: all are back, byte for byte', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    fs.writeFileSync(list, forty());
    assert.equal(parkMacros(t.client).length, 1);
    assert.deepEqual(names(list), Array.from({ length: 18 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`), 'the first 18 by name stay');
    assert.equal(names(parkedName(list)).length, 22);
    assert.equal(fs.readFileSync(backupName(list), 'latin1'), forty(), 'the list as it was is kept');
    // again with nothing new: nothing changes
    const before = [fs.readFileSync(list), fs.readFileSync(parkedName(list))];
    assert.deepEqual(parkMacros(t.client), []);
    assert.ok(fs.readFileSync(list).equals(before[0]) && fs.readFileSync(parkedName(list)).equals(before[1]));
    // on again
    assert.equal(unparkMacros(t.client).length, 1);
    assert.equal(fs.readFileSync(list, 'latin1'), forty(), 'every macro back, in the order the game writes them');
    assert.ok(!fs.existsSync(parkedName(list)), 'nothing left waiting');
    assert.deepEqual(unparkMacros(t.client), []);
  } finally {
    t.done();
  }
});

test('switch off: the macro made last always stays, so a new one can never take a parked id', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    // the newest (id 40) is the last by name here
    fs.writeFileSync(list, Array.from({ length: 40 }, (_, i) => macro(i + 1, `M${String(i + 1).padStart(2, '0')}`)).join(''));
    parkMacros(t.client);
    const kept = names(list);
    assert.equal(kept.length, 18);
    assert.deepEqual(kept.slice(0, 17), Array.from({ length: 17 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`));
    assert.equal(kept[17], 'M40', 'the newest one in place of the 18th by name');
    assert.ok(Math.max(...idsOf(list)) > Math.max(...idsOf(parkedName(list))), 'the highest id is among those that stay');
    // while it is off the player deletes two, edits one and makes a new one (the game gives it id 41)
    const playing = readMacros(list).filter((m) => m.name !== 'M02' && m.name !== 'M03').map((m) => m.bytes.toString('latin1'));
    fs.writeFileSync(list, playing.join('').replace('/say M05', '/say edited') + macro(41, 'Anew'));
    unparkMacros(t.client);
    const all = names(list);
    assert.equal(all.length, 39, '40 - 2 deleted + 1 new');
    assert.deepEqual(all, [...all].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())), 'sorted by name as the game does');
    assert.ok(!all.includes('M02') && all.includes('Anew') && all.includes('M39'));
    assert.equal(new Set(idsOf(list)).size, 39, 'no id twice');
    assert.ok(fs.readFileSync(list, 'latin1').includes('/say edited'));
  } finally {
    t.done();
  }
});

test('on again with an id taken meanwhile: the parked macro gets a new id, nothing is pushed out', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    fs.writeFileSync(list, forty());
    parkMacros(t.client);
    const parkedId = idsOf(parkedName(list))[0];
    fs.appendFileSync(list, macro(parkedId, 'Zz took the id'));
    unparkMacros(t.client);
    assert.equal(names(list).length, 41);
    assert.equal(new Set(idsOf(list)).size, 41);
    assert.equal(readMacros(list).find((m) => m.name === 'Zz took the id').id - 16777216, parkedId, 'the macro in the list keeps its id');
  } finally {
    t.done();
  }
});

test('more waiting than the client holds: the first by name come back, the rest stay parked', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    fs.writeFileSync(list, Array.from({ length: 10 }, (_, i) => macro(200 + i, `A${i}`)).join(''));
    fs.writeFileSync(parkedName(list), Array.from({ length: 105 }, (_, i) => macro(i + 1, `P${String(i + 1).padStart(3, '0')}`)).join(''));
    unparkMacros(t.client);
    assert.equal(names(list).length, MACRO_SLOTS.character);
    assert.deepEqual(names(parkedName(list)), Array.from({ length: 105 - (MACRO_SLOTS.character - 10) }, (_, i) => `P${String(MACRO_SLOTS.character - 10 + i + 1).padStart(3, '0')}`));
  } finally {
    t.done();
  }
});

test('lists as the game writes them: several lines, CRLF, no line break at the end, the "local" list', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    const local = t.file('Mageme', 'macros-local.txt');
    const cache = Array.from({ length: 20 }, (_, i) => macro(i + 1, `C${String(i + 1).padStart(2, '0')}`, `/cast A${i}\r\n/cast B\r\nMACRO 5 "not a header"`, '\r\n')).join('');
    fs.writeFileSync(list, cache.replace(/\r\n$/, ''));
    fs.writeFileSync(local, Array.from({ length: 5 }, (_, i) => macro(30 + i, `B local ${i}`)).join(''));
    assert.equal(readMacros(list).length, 20, 'a line that looks like a header inside a macro is its text');
    parkMacros(t.client);
    // 25 in all: 18 stay over both lists - the 5 local ones sort first ("b" before "c") and hold
    // the newest id, then C01..C13
    assert.equal(names(local).length, 5);
    assert.deepEqual(names(list), Array.from({ length: 13 }, (_, i) => `C${String(i + 1).padStart(2, '0')}`));
    assert.equal(names(parkedName(list)).length, 7);
    assert.ok(!fs.existsSync(parkedName(local)), 'no local macro had to leave');
    unparkMacros(t.client);
    assert.equal(fs.readFileSync(list, 'latin1'), cache, 'all back with their own line ends (and the missing last one added)');
    assert.equal(names(local).length, 5);
  } finally {
    t.done();
  }
});

test('a file that is not a macro list is never rewritten', () => {
  const t = wtf();
  try {
    const list = t.file('Mageme');
    const other = t.file('Rogueme');
    fs.writeFileSync(list, forty() + 'something else\n');
    fs.writeFileSync(other, forty().replace(/END\n$/, ''));
    for (const file of [list, other]) {
      const bytes = fs.readFileSync(file);
      assert.throws(() => readMacros(file));
      assert.throws(() => parkMacros(t.client));
      assert.ok(fs.readFileSync(file).equals(bytes));
    }
    // short lists, an account's own list and a client without WTF: nothing to do
    fs.writeFileSync(list, forty().split('END\n').slice(0, 18).join('END\n') + 'END\n');
    fs.rmSync(other);
    fs.writeFileSync(path.join(t.client, 'WTF', 'Account', 'TESTACC', 'macros-cache.txt'), forty());
    assert.deepEqual(parkMacros(t.client), []);
    assert.equal(names(path.join(t.client, 'WTF', 'Account', 'TESTACC', 'macros-cache.txt')).length, 40, "the account's list is not a character's");
    assert.deepEqual(parkMacros(path.join(t.client, 'nothing')), []);
    assert.deepEqual(unparkMacros(path.join(t.client, 'nothing')), []);
  } finally {
    t.done();
  }
});

test('the Game settings tab names the same numbers', () => {
  const tab = fs.readFileSync(path.join(launcher, 'src/renderer/components/tabs/GameSettingsTab.tsx'), 'utf8');
  const note = tab.match(/key: 'characterMacros',[\s\S]*?note: '([^']*)'/);
  assert.ok(note, 'no characterMacros row in GameSettingsTab.tsx');
  assert.ok(note[1].includes(`${MACRO_SLOTS.character} macros instead of ${MACRO_SLOTS.account}`), note[1]);
  assert.ok(note[1].includes(`(${MACRO_SLOTS.account + MACRO_SLOTS.character} with the ${MACRO_SLOTS.account} account macros)`), note[1]);
});

// ---- the launcher's own way: patchExecutable (exePatches.ts) with the switch off and on ----
// Bundled as scripts/test-config.mjs does it: the log, the preferences, the update server (none:
// the exe falls back on the copy WoW.exe.orig it makes of the client's exe) and the game-process
// check are stubs, the rest is the launcher's code.
{
  const require = createRequire(import.meta.url);
  const esbuild = require('esbuild');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-macro-patcher-'));
  globalThis.__prefs = { data: {} };
  const stubs = {
    'electron-log/main': `export default { log() {}, warn(...a) { (globalThis.__warned ??= []).push(a.join(' ')); }, error() {} };`,
    './preferences': `export default globalThis.__prefs;`,
    './clientFiles': `export const fetchClientFile = async () => { throw new Error('no server in this test'); };`,
    './clientManifest': `export const fetchManifest = async () => ({ ok: false });`,
    './gameProcess': `export const isGameRunning = async () => false;`,
  };
  const out = path.join(root, 'patcher.bundle.cjs');
  await esbuild.build({
    entryPoints: [path.join(launcher, 'src/main/modules/exePatches.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'error',
    plugins: [{
      name: 'outside-electron',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => {
          if (stubs[a.path] !== undefined) return { path: a.path, namespace: 'stub' };
          const alias = /^~(common|main)\/(.+)$/.exec(a.path);
          return alias ? { path: path.join(launcher, 'src', alias[1], `${alias[2]}.ts`) } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js' }));
      },
    }],
  });
  const { patchExecutable } = require(out);
  let folders = 0;
  const patched = async (exe, config) => {
    const client = path.join(root, `client${++folders}`);
    fs.mkdirSync(client);
    fs.writeFileSync(path.join(client, 'WoW.exe'), exe);
    globalThis.__prefs.data = { clientDir: client, config };
    globalThis.__warned = [];
    assert.equal(await patchExecutable(), 'patched');
    return { client, exe: fs.readFileSync(path.join(client, 'WoW.exe')), warned: globalThis.__warned };
  };
  try {
    const off = await patched(pristine, {});
    const on = await patched(pristine, { characterMacros: true });
    test('Game settings: the switch is off unless the player turns it on', () => {
      assert.equal(macroSlotEdits(off.exe).state, 'off');
      assert.equal(macroSlotEdits(on.exe).state, 'on');
      assert.deepEqual(on.warned.filter((w) => /characterMacros/.test(w)), []);
    });
    test('Game settings: on and off differ in exactly the macro edits, the other tweaks are the same', () => {
      assert.ok(apply(off.exe, edits.on).equals(on.exe));
      assert.ok(apply(on.exe, edits.off).equals(off.exe));
    });
    const fromOn = await patched(apply(pristine, edits.on), { characterMacros: false });
    test('Game settings: a template that already has the switch on can be switched off', () => {
      assert.ok(fromOn.exe.equals(off.exe));
    });
    const stranger = await patched(Buffer.alloc(pristine.length), { characterMacros: true });
    test('Game settings: a different WoW.exe is left without the macro edits, with a line in the log', () => {
      for (const [offset, bytes] of edits.on.filter(([, b]) => b.some((x) => x !== 0)))
        assert.ok(!stranger.exe.subarray(offset, offset + bytes.length).equals(Buffer.from(bytes)), 'macro bytes in a foreign exe');
      assert.ok(stranger.warned.some((w) => /characterMacros/.test(w)), 'no warning in the log');
    });
    // a character with 40 macros: Apply with the switch on, off, on - through the launcher's own call
    const client = path.join(root, `client${++folders}`);
    const character = path.join(client, 'WTF', 'Account', 'A', 'SoloShell', 'Mageme');
    fs.mkdirSync(character, { recursive: true });
    const list = path.join(character, 'macros-cache.txt');
    fs.writeFileSync(list, forty());
    fs.writeFileSync(path.join(client, 'WoW.exe'), pristine);
    const apply2 = async (config) => {
      globalThis.__prefs.data = { clientDir: client, config };
      assert.equal(await patchExecutable(), 'patched');
      return { state: macroSlotEdits(fs.readFileSync(path.join(client, 'WoW.exe')))?.state ?? 'other', inList: names(list).length, parked: names(parkedName(list)).length };
    };
    const steps = [await apply2({ characterMacros: true }), await apply2({}), await apply2({}), await apply2({ characterMacros: true })];
    test('Game settings: off sets the extra macros aside with the exe at 18, on brings them back with the exe at 108', () => {
      assert.deepEqual(steps, [
        { state: 'on', inList: 40, parked: 0 },
        { state: 'off', inList: 18, parked: 22 },
        { state: 'off', inList: 18, parked: 22 },
        { state: 'on', inList: 40, parked: 0 },
      ]);
      assert.equal(fs.readFileSync(list, 'latin1'), forty());
    });
    // A WoW.exe other than the one the edits fit stays at 18 whatever the switch says: then the macros must
    // wait too. (Without a server the patcher's template is the copy WoW.exe.orig it made.)
    const template = path.join(client, 'WoW.exe.orig');
    fs.writeFileSync(template, Buffer.alloc(pristine.length));
    const foreign = await apply2({ characterMacros: true });
    test('Game settings: with a WoW.exe the edits do not fit, the switch on still sets the macros aside', () => {
      assert.deepEqual(foreign, { state: 'other', inList: 18, parked: 22 });
    });
    // a list the launcher cannot read: nothing is written, not even the exe
    fs.writeFileSync(template, pristine);
    await apply2({ characterMacros: true });
    const exeOn = fs.readFileSync(path.join(client, 'WoW.exe'));
    fs.writeFileSync(list, forty() + 'garbage\n');
    globalThis.__prefs.data = { clientDir: client, config: {} };
    const refused = await patchExecutable();
    test('Game settings: a macro list the launcher cannot read keeps the exe as it is', () => {
      assert.equal(refused, 'failed');
      assert.ok(fs.readFileSync(path.join(client, 'WoW.exe')).equals(exeOn), 'the exe still holds more macros');
      assert.equal(fs.readFileSync(list, 'latin1'), forty() + 'garbage\n');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (option('--write')) {
  const out = path.resolve(option('--write'));
  for (const never of [exeFile, download]) assert.notEqual(out.toLowerCase(), never.toLowerCase(), 'never over the source or the download');
  fs.writeFileSync(out, apply(pristine, edits.on));
  console.log('wrote', out);
}
console.log(`PASS: ${passed} tests (${MACRO_SLOTS.character} character macros, ${edits.on.length} edits)`);
