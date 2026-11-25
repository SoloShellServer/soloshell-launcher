/**
 * Game settings "More character macros": what is written into WoW.exe so that a character holds
 * MACRO_SLOTS.character macros instead of 18 (a spell dragged out of a
 * companion's spellbook is a character macro, and 18 are soon used up). No Electron in here, so
 * scripts/test-macro-slots.mjs can load it as it is.
 *
 * The limit is the client's alone. Macros live in its WTF folder, the server never sees them, and
 * an action button stores a macro's id, not its index. The client (UIMacros.cpp, VA 0x4effe0 onwards)
 * keeps a list of macros and, at VA 0xbdcc60, a flat table of 2 x 18 macro ids: row 0 the account's
 * macros, row 1 the character's, each sorted by name and without gaps. A Lua macro index is a
 * place in that table, which is why character macros start at 19.
 *
 * The account's row stays as it is, so character macros still start at 19 and every addon that
 * counts from there (SuperMacro, Clique ...) goes on working; only the character's row gets longer.
 * The table sits between other globals and cannot grow where it is: it moves into the unused tail
 * of the section .tdata, with room for 18 + 108 ids. The bounds of the table become 126 (they are
 * compared as a signed byte: 127 is the end of what same-length edits can do). The limit per kind,
 * previously one 18 for both, is read from a table of two, in four short pieces of code in .tdata
 * the original instructions jump through. GetNumMacros() returns the character's limit as a third
 * value: that is how the client's macro window (Blizzard_MacroUI in patch-S.mpq) and the companion
 * addon know how many there are.
 *
 * Switching it off again must not cost a macro: the unchanged client reads the
 * first 18 macros of a character's file and writes only those back at the next logout. So before
 * the exe goes back to 18, the launcher sets the others aside (parkMacros), and brings them back
 * when the switch is on again (unparkMacros) - see there.
 */
import fs from 'fs';
import path from 'path';

export const MACRO_SLOTS = { account: 18, character: 108 } as const;

export type ExeEdit = [offset: number, bytes: number[]];

// Virtual addresses in WoW.exe. Sections .text to .data sit in the file as in memory, but not .tdata.
const fileOf = (va: number) =>
	va >= 0xd06000 ? va - 0xd06000 + 0x48e000 : va - 0x400000;

const COUNTS = 0xbdcc00; // macros per kind
const CACHED = 0xbdcd04; // of those, the ones kept in macros-cache.txt
const OLD_TABLE = 0xbdcc60;
const PUSH_NUMBER = 0x6f3810; // lua_pushnumber(L in ecx, double on the stack)
const FULL_MESSAGE = 0x84cbdc; // "CreateMacro() failed, already have %d macros"

// Our part of .tdata: earlier additions to the exe end at 0xd068c0, the glue function table of
// our client download sits at 0xd06900-0xd06977.
const LIMITS = 0xd06980; // two limits (account, character) and the limit a refused macro ran into
const LAST_LIMIT = LIMITS + 8;
const CODE = 0xd06990;
const TABLE = 0xd06a00;

const hex = (text: string) =>
	(text.replace(/\s/g, '').match(/../g) ?? []).map(b => parseInt(b, 16));
const le32 = (value: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(value >>> 0);
	return b.toString('hex');
};
const zeros = (count: number) => '00'.repeat(count);

/** [VA, the bytes of the unchanged exe, the bytes with more macros]. */
const changes = (): [number, string, string][] => {
	const { account, character } = MACRO_SLOTS;
	const total = account + character;
	if (account !== 18 || character < 18 || total > 127)
		throw new Error('MACRO_SLOTS: 18 account macros, and at most 127 in all');
	const ids = le32(total).slice(0, 2);
	const table = le32(TABLE);
	const old = le32(OLD_TABLE);
	const limits = le32(LIMITS);

	// The pieces of code in .tdata, one after the other. Each stands in for the instructions at
	// `from` (`original`, written over with a jump there and nops) and ends with a jump on to
	// `resume`, the instruction after them - or, without one, with a return of its own.
	let at = CODE;
	const pieces: [number, string, string][] = [];
	const piece = (
		from: number,
		original: string,
		resume: number | undefined,
		body: (start: number) => string
	) => {
		const start = at;
		let code = body(start).replace(/\s/g, '');
		if (resume !== undefined)
			code += 'e9' + le32(resume - (start + code.length / 2 + 5));
		at += code.length / 2;
		const replaced = original.replace(/\s/g, '');
		const jump =
			'e9' + le32(start - (from + 5)) + '90'.repeat(replaced.length / 2 - 5);
		pieces.push([from, replaced, jump], [start, zeros(code.length / 2), code]);
	};

	const number = Buffer.alloc(8);
	number.writeDoubleLE(character); // a small whole number: its low half is 0
	// GetNumMacros, its last instructions (mov eax, 2; pop esi; mov esp, ebp; pop ebp; ret):
	// push the character's limit as a third number first, and return three.
	piece(
		0x4f1756,
		'b802000000 5e 8be5 5d c3',
		undefined,
		start =>
			`68${number.toString('hex', 4)} 6a00` + // push the double
			` 8bce e8${le32(PUSH_NUMBER - (start + 14))}` + // mov ecx, esi; call lua_pushnumber
			' b803000000 5e 8be5 5d c3'
	);
	// Loading macros-cache.txt (esi = kind, eax = how many of them are in), was cmp eax, 18:
	// lea edi, [esi*4 + counts]; cmp eax, [esi*4 + limits]
	piece(
		0x4f06ee,
		`83f812 8d3cb5${le32(COUNTS)}`,
		0x4f06f8,
		() => `8d3cb5${le32(COUNTS)} 3b04b5${limits}`
	);
	// CreateMacro (eax = kind, edx = how many), was cmp edx, 18: mov ecx, [eax*4 + limits];
	// mov [last limit], ecx (for the message below); cmp edx, ecx; lea ecx, [eax*4 + counts]
	piece(
		0x4f103f,
		`83fa12 8d0c85${le32(COUNTS)}`,
		0x4f1049,
		() => `8b0c85${limits} 890d${le32(LAST_LIMIT)} 3bd1 8d0c85${le32(COUNTS)}`
	);
	// ... and the same check for the macros that go into the cache file:
	// cmp edx, [eax*4 + limits]; lea ecx, [eax*4 + cached]
	piece(
		0x4f105c,
		`83fa12 8d0c85${le32(CACHED)}`,
		0x4f1066,
		() => `3b1485${limits} 8d0c85${le32(CACHED)}`
	);
	// "already have %d macros", was push 18: push [last limit]; push the text
	piece(
		0x4f16a0,
		`6a12 68${le32(FULL_MESSAGE)}`,
		0x4f16a7,
		() => `ff35${le32(LAST_LIMIT)} 68${le32(FULL_MESSAGE)}`
	);
	if (at > TABLE) throw new Error('macro slots: the code pieces run into the table');

	return [
		// the table: its address at every use, and its size where the code walks or checks it.
		// The account's row keeps its 18 places, so the character's row still starts 72 bytes in.
		[0x4f0ad4, `8d0cc5${old}`, `8d0cc5${table}`], // saving
		[0x4f0d3b, 'b924000000', `b9${le32(total)}`], // rebuilding: clear all ids,
		[0x4f0d40, `bf${old}`, `bf${table}`],
		[0x4f0d47, 'b848000000', `b8${le32(4 * character)}`], // a sort buffer for the longer row
		[0x4f0d58, `c745fc${old}`, `c745fc${table}`],
		[0x4f0e40, '83f924', `83f9${ids}`], // index -> macro
		[0x4f0e48, `8b148d${old}`, `8b148d${table}`],
		[0x4f0eb0, '83f924', `83f9${ids}`], // index -> id
		[0x4f0eb8, `8b048d${old}`, `8b048d${table}`],
		[0x4f0ec2, `390c85${old}`, `390c85${table}`], // id -> index
		[0x4f0ecc, '83f824', `83f8${ids}`],
		[0x4f0fb0, `390c85${old}`, `390c85${table}`], // name -> index
		[0x4f0fba, '83f824', `83f8${ids}`],
		...pieces,
		// the two limits, and 18 as the limit of a macro that was refused before any was counted
		[LIMITS, zeros(12), le32(account) + le32(character) + le32(account)],
		[TABLE, zeros(4 * total), zeros(4 * total)] // must be free
	];
};

/**
 * The edits for the two positions of the switch, as patcher.ts applies its 'bytes' tweaks, and
 * which of the two `exe` holds right now. Undefined when `exe` is not the WoW.exe they were made
 * for: every place must hold the bytes of the unchanged client (or every place ours, in a
 * template that was copied from a changed exe), or nothing is touched.
 */
export const macroSlotEdits = (
	exe: Buffer
): { on: ExeEdit[]; off: ExeEdit[]; state: 'on' | 'off' } | undefined => {
	const on: ExeEdit[] = [];
	const off: ExeEdit[] = [];
	let isOff = true;
	let isOn = true;
	for (const [va, original, changed] of changes()) {
		const before = hex(original);
		const after = hex(changed);
		const offset = fileOf(va);
		if (before.length !== after.length)
			throw new Error(`macro slots: lengths differ at VA 0x${va.toString(16)}`);
		const there = exe.subarray(offset, offset + before.length);
		isOff = isOff && there.equals(Buffer.from(before));
		isOn = isOn && there.equals(Buffer.from(after));
		on.push([offset, after]);
		off.push([offset, before]);
	}
	return isOff || isOn ? { on, off, state: isOff ? 'off' : 'on' } : undefined;
};

/** How many macros a macros-cache.txt holds: one "MACRO <id> ..." line each. */
export const countMacros = (text: string) =>
	(text.match(/^MACRO \d+ /gm) ?? []).length;

// ---- the macro lists of the characters, for the switch going off and on again ----

/** A character's macros: the list the game keeps, and the one for macros made as "local". */
const LISTS = ['macros-cache.txt', 'macros-local.txt'];
/** Where the macros that the unchanged client would not read are parked. */
export const parkedName = (file: string) => `${file}.parked`;
/** The list as it was before the launcher last rewrote it. */
export const backupName = (file: string) => `${file}.bak`;

type Macro = { id: number; name: string; bytes: Buffer };

/**
 * The macros of a list, each with the bytes it takes in the file: from its line
 * `MACRO <id> "<name>" <icon>` to its line END, as the client reads them. Throws when the file
 * holds anything else - a list the launcher does not understand is never rewritten.
 */
export const readMacros = (file: string): Macro[] => {
	if (!fs.existsSync(file)) return [];
	const bytes = fs.readFileSync(file);
	const text = bytes.toString('latin1');
	const macros: Macro[] = [];
	let open: { id: number; name: string; start: number } | undefined;
	for (let at = 0; at < text.length; ) {
		const newline = text.indexOf('\n', at);
		const end = newline < 0 ? text.length : newline + 1;
		const line = text.slice(at, end).replace(/\r?\n$/, '');
		if (!open) {
			const head = /^MACRO (\d+) "(.*)" \S*\s*$/.exec(line);
			if (head) open = { id: Number(head[1]), name: head[2], start: at };
			else if (line.trim() !== '')
				throw new Error(`${file}: not a macro list (line "${line.slice(0, 40)}")`);
		} else if (line === 'END') {
			// every macro ends with a line break (its own kind), even the last one of a file that
			// has none there
			const own = bytes.subarray(open.start, end);
			const lineBreak = own.includes('\r\n') ? '\r\n' : '\n';
			macros.push({
				id: open.id,
				name: open.name,
				bytes: newline < 0 ? Buffer.concat([own, Buffer.from(lineBreak)]) : own
			});
			open = undefined;
		}
		at = end;
	}
	if (open) throw new Error(`${file}: the macro "${open.name}" has no END`);
	return macros;
};

/** As the client sorts them: by name, upper and lower case alike. */
const byName = (macros: Macro[]) =>
	macros
		.map((macro, index) => ({ macro, index, key: macro.name.toLowerCase() }))
		.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index))
		.map(x => x.macro);

/** Writes a list in one move: a file beside it first, then over the old one. */
const writeMacros = (file: string, macros: Macro[]) => {
	const fresh = `${file}.new`;
	fs.writeFileSync(fresh, Buffer.concat(macros.map(m => m.bytes)));
	fs.renameSync(fresh, file);
};

const withId = (macro: Macro, id: number): Macro => ({
	...macro,
	id,
	bytes: Buffer.from(
		macro.bytes.toString('latin1').replace(/^MACRO \d+ /, `MACRO ${id} `),
		'latin1'
	)
});

/** The folders WTF\Account\<account>\<realm>\<character> of a client. */
const characterFolders = (clientDir: string) => {
	const folders = (dir: string) =>
		fs.existsSync(dir)
			? fs
					.readdirSync(dir, { withFileTypes: true })
					.filter(e => e.isDirectory())
					.map(e => path.join(dir, e.name))
			: [];
	return folders(path.join(clientDir, 'WTF', 'Account')).flatMap(account =>
		folders(account).flatMap(folders)
	);
};

const characterLists = (character: string) =>
	LISTS.map(name => {
		const file = path.join(character, name);
		return { file, macros: readMacros(file), parked: readMacros(parkedName(file)) };
	});

/**
 * The switch goes off, or is off: no character may have more than 18 macros in its lists when the
 * unchanged client next reads them, because it would write only the first 18 back. For each
 * character with more, 18 stay and the others move into `<list>.parked` beside the list.
 *
 * Which 18: the first by name, as the game shows them - except that the macro made last (the
 * highest id) always stays. The client numbers a new macro one above the highest id it has read;
 * with the newest one among the 18, a macro made while the switch is off can never get the id of a
 * parked one, and every action button finds the macro it was made for when they come back.
 *
 * The list as it was is kept as `<list>.bak`. Throws before any of a character's lists are changed
 * when one of its lists cannot be read as one; the caller then leaves WoW.exe alone. Returns a
 * line per character it changed.
 */
export const parkMacros = (clientDir: string) => {
	const done: string[] = [];
	for (const character of characterFolders(clientDir)) {
		const lists = characterLists(character);
		const all = lists.flatMap(l => l.macros);
		if (all.length <= MACRO_SLOTS.account) continue;
		const keep = new Set(byName(all).slice(0, MACRO_SLOTS.account));
		const newest = all.reduce((a, b) => (b.id > a.id ? b : a));
		if (!keep.has(newest)) {
			keep.delete(byName([...keep])[MACRO_SLOTS.account - 1]);
			keep.add(newest);
		}
		for (const list of lists) {
			const leaving = list.macros.filter(m => !keep.has(m));
			if (!leaving.length) continue;
			fs.copyFileSync(list.file, backupName(list.file));
			// first the parked ones are safe on disk, then the list gets shorter
			const ids = new Set(leaving.map(m => m.id));
			writeMacros(parkedName(list.file), [
				...list.parked.filter(m => !ids.has(m.id)),
				...leaving
			]);
			writeMacros(list.file, byName(list.macros.filter(m => keep.has(m))));
		}
		done.push(
			`${character}: ${all.length - keep.size} of ${all.length} macros set aside`
		);
	}
	return done;
};

/**
 * The switch is on (and WoW.exe holds more again): the parked macros of every character go back
 * into their lists and the `.parked` files are gone. Should a parked macro's id be taken by now
 * (a list changed by other hands), it gets a new one rather than push the other out; should there
 * be more than the client holds, the first by name come back and the rest stay parked.
 */
export const unparkMacros = (clientDir: string) => {
	const done: string[] = [];
	for (const character of characterFolders(clientDir)) {
		const lists = characterLists(character);
		const waiting = lists.reduce((n, l) => n + l.parked.length, 0);
		if (!waiting) {
			// an empty parked file is only litter
			for (const l of lists)
				if (fs.existsSync(parkedName(l.file))) fs.unlinkSync(parkedName(l.file));
			continue;
		}
		const taken = new Set(lists.flatMap(l => l.macros.map(m => m.id)));
		let highest = Math.max(
			...lists.flatMap(l => [...l.macros, ...l.parked].map(m => m.id))
		);
		const room =
			MACRO_SLOTS.character - lists.reduce((n, l) => n + l.macros.length, 0);
		// which come back if there is not room for all: the first by name
		const back = new Set(
			byName(lists.flatMap(l => l.parked)).slice(0, Math.max(0, room))
		);
		for (const list of lists) {
			if (!list.parked.length) continue;
			const returning = list.parked
				.filter(m => back.has(m))
				.map(m => {
					const fresh = taken.has(m.id) ? withId(m, ++highest) : m;
					taken.add(fresh.id);
					return fresh;
				});
			const staying = list.parked.filter(m => !back.has(m));
			if (returning.length) {
				if (fs.existsSync(list.file))
					fs.copyFileSync(list.file, backupName(list.file));
				// first the list is whole on disk, then the parked file goes
				writeMacros(list.file, byName([...list.macros, ...returning]));
			}
			if (staying.length) writeMacros(parkedName(list.file), staying);
			else fs.unlinkSync(parkedName(list.file));
		}
		done.push(`${character}: ${back.size} of ${waiting} macros back`);
	}
	return done;
};
