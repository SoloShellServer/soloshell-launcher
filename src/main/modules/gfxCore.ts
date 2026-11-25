import path from 'node:path';
import crypto from 'node:crypto';

import fs from 'fs-extra';

/**
 * The graphics mod of the Mods tab, the part without Electron: a switch, and off means the plain
 * 1.12.1 graphics again. gfx.ts wires it to the settings and the window;
 * scripts/test-gfx.mjs runs it against throwaway folders.
 *
 * The mod is our own Direct3D 9 proxy: cmproxy.dll, which the client's loader (ssloader.dll) loads
 * when it is named in dlls.txt, its compiled shaders (cmproxy_*.bin) and its settings
 * (cmproxy.ini). All of it, the shaders too, is in one folder of the game folder; the DLL takes every
 * path from its own location, and the loader takes a path from the game folder:
 *
 *   <game>\cmproxy\cmproxy.dll, cmproxy_*.bin, cmproxy.ini, cmproxy.log
 *
 * It changes nothing on the disk but those files: every effect is drawn while the game is running. So
 * the switch is the line in dlls.txt:
 *
 *   dlls.txt names cmproxy\cmproxy.dll   the mod is on
 *   the line is gone                     the game is the plain client again; the files stay where they are
 *
 * Before the cmproxy folder existed, everything was next to WoW.exe, named in dlls.txt as cmproxy.dll: a build
 * placed that way is in use like any other build placed by hand (below), and when the launcher's
 * own takes its place the settings move into the folder and the old files go.
 *
 * The files come with the launcher itself (resources/gfx, made by `py tools\proxy.py bundle` in
 * _ClientModding), with a list of their checksums. Since launcher 1.2.16 a newer version comes
 * from the launcher's own server as well (GfxOffer below; `py tools\proxy.py publish`): the mod is
 * ours, and that server is where the launcher itself is updated from - the same trust, no new
 * one. It is still never taken from a third-party host, and only files of the mod's own kinds.
 *
 * Whoever builds the mod puts test builds into the same game folder by hand. The launcher must not
 * take those away again with the next Play, so it writes down what it placed
 * (Data\_packs\gfx\placed.json): files that are neither this launcher's nor the ones it placed
 * before are somebody else's build and stay in use until the player asks for the launcher's own.
 */

export const GFX = {
	id: 'gfx',
	dll: 'cmproxy.dll',
	ini: 'cmproxy.ini',
	/** in the game folder: all of the mod */
	folder: 'cmproxy',
	/** what dlls.txt names */
	line: 'cmproxy\\cmproxy.dll'
} as const;

/** what a bundle may hold: the DLL, its shaders, its settings - nothing else is ever written */
const FILE_NAME = /^cmproxy(_[a-z0-9_]{1,40})?\.(dll|bin|ini)$/;
const SHA256 = /^[0-9a-f]{64}$/;

export type GfxFile = { name: string; size: number; sha256: string };
/** `serial`: the version's place in the order of versions (0: a bundle from before serials) */
export type GfxBundle = { dir: string; version: string; serial: number; files: GfxFile[] };

const sha256 = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const statOrNull = (file: string) => fs.stat(file).catch(() => null);

// ---------------------------------------------------------------------------------------------
// dlls.txt (website/client-overlay/ssloader/ssloader.c reads it: one DLL per line, # and ; are
// comments). Only our one line is ever added or taken out; every other line stays as it is, with
// the file's own line ends. The same rules as packsCore.ts keeps for the HD pack's helper DLL -
// written out here once more because this file has to load in plain Node for its tests, which
// resolves no import of a neighbouring module without its extension.

const readDlls = async (file: string) => {
	const raw = (await fs.pathExists(file)) ? await fs.readFile(file, 'utf8') : '';
	return {
		bom: raw.startsWith('﻿'),
		eol: raw.includes('\n') && !raw.includes('\r\n') ? '\n' : '\r\n',
		lines: raw.replace(/^﻿/, '').split(/\r?\n/)
	};
};

const writeDlls = async (
	file: string,
	{ bom, eol, lines }: { bom: boolean; eol: string; lines: string[] }
) => {
	const kept = [...lines];
	while (kept.length && !kept[kept.length - 1]?.trim()) kept.pop();
	// nothing left but blank lines: the download has no dlls.txt, so neither do we
	if (!kept.length) return fs.remove(file);
	const tmp = `${file}.tmp`;
	await fs.writeFile(tmp, (bom ? '﻿' : '') + kept.join(eol) + eol, 'utf8');
	await fs.rename(tmp, file);
};

const isDllLine = (name: string) => (line: string) =>
	line.trim().toLowerCase().replace(/\//g, '\\') === name.toLowerCase();

const dllListed = async (clientDir: string, name: string) =>
	(await readDlls(path.join(clientDir, 'dlls.txt'))).lines.some(isDllLine(name));

/** true: the line was added. */
const listDll = async (clientDir: string, name: string) => {
	const file = path.join(clientDir, 'dlls.txt');
	const d = await readDlls(file);
	if (d.lines.some(isDllLine(name))) return false;
	while (d.lines.length && !d.lines[d.lines.length - 1]?.trim()) d.lines.pop();
	d.lines.push(name);
	await writeDlls(file, d);
	return true;
};

/** true: the line was taken out. */
const unlistDll = async (clientDir: string, name: string) => {
	const file = path.join(clientDir, 'dlls.txt');
	const d = await readDlls(file);
	if (!d.lines.some(isDllLine(name))) return false;
	await writeDlls(file, { ...d, lines: d.lines.filter(l => !isDllLine(name)(l)) });
	return true;
};

/**
 * The files the launcher carries, checked against their own list. Undefined when there are none
 * (a launcher built without the mod) or when one of them is not what the list says.
 */
export const readGfxBundle = async (dir: string): Promise<GfxBundle | undefined> => {
	let list: unknown;
	try {
		list = await fs.readJSON(path.join(dir, 'manifest.json'));
	} catch {
		return undefined;
	}
	const m = list as { version?: unknown; serial?: unknown; files?: unknown } | null;
	if (!m || typeof m.version !== 'string' || !/^[\w.-]{1,40}$/.test(m.version)) return undefined;
	if (!Array.isArray(m.files)) return undefined;
	const serial = typeof m.serial === 'number' && Number.isSafeInteger(m.serial) && m.serial > 0 ? m.serial : 0;
	const files: GfxFile[] = [];
	for (const f of m.files as { name?: unknown; size?: unknown; sha256?: unknown }[]) {
		if (
			typeof f?.name !== 'string' ||
			!FILE_NAME.test(f.name) ||
			typeof f.size !== 'number' ||
			typeof f.sha256 !== 'string' ||
			!SHA256.test(f.sha256) ||
			files.some(x => x.name === f.name)
		)
			return undefined;
		let data: Buffer;
		try {
			data = await fs.readFile(path.join(dir, f.name));
		} catch {
			return undefined;
		}
		if (data.length !== f.size || sha256(data) !== f.sha256) return undefined;
		files.push({ name: f.name, size: f.size, sha256: f.sha256 });
	}
	if (!files.some(f => f.name === GFX.dll) || !files.some(f => f.name === GFX.ini)) return undefined;
	return { dir, version: m.version, serial, files };
};

/**
 * A version of the mod the server has on offer: a mod update must not need a new launcher, the
 * launcher notices the new version, fetches it and puts it in place.
 *
 * `serial` is the version's place in the order of versions: the launcher takes an offer only when
 * its serial is higher than that of what it has. `minLauncher`: the offer needs at least this
 * launcher (a later version of the mod may come with files this one would not know to place).
 */
export type GfxOffer = { version: string; serial: number; minLauncher?: string; files: GfxFile[] };

/**
 * The server's offer (gfx.json), or undefined when that is nothing this launcher takes: a name, a
 * serial, and only files of the mod's own kinds by their plain names, each with size and SHA-256,
 * the DLL and the settings among them. What the list says is all a download is checked against.
 */
export const parseGfxOffer = (body: unknown): GfxOffer | undefined => {
	const m = body as { version?: unknown; serial?: unknown; minLauncher?: unknown; files?: unknown } | null;
	// the version names a folder of the store: one plain name, not "." or ".." (the same rule as the backend's)
	if (!m || typeof m.version !== 'string' || !/^[\w.-]{1,40}$/.test(m.version) || /^\.+$/.test(m.version))
		return undefined;
	if (typeof m.serial !== 'number' || !Number.isSafeInteger(m.serial) || m.serial < 1) return undefined;
	if (!Array.isArray(m.files) || m.files.length > 200) return undefined;
	const files: GfxFile[] = [];
	for (const f of m.files as { name?: unknown; size?: unknown; sha256?: unknown }[]) {
		if (
			typeof f?.name !== 'string' ||
			!FILE_NAME.test(f.name) ||
			typeof f.size !== 'number' ||
			!Number.isSafeInteger(f.size) ||
			f.size < 1 ||
			f.size > 64 * 1024 * 1024 ||
			typeof f.sha256 !== 'string' ||
			!SHA256.test(f.sha256) ||
			files.some(x => x.name === f.name)
		)
			return undefined;
		files.push({ name: f.name, size: f.size, sha256: f.sha256 });
	}
	if (!files.some(f => f.name === GFX.dll) || !files.some(f => f.name === GFX.ini)) return undefined;
	const minLauncher =
		typeof m.minLauncher === 'string' && /^\d+(\.\d+){0,3}$/.test(m.minLauncher) ? m.minLauncher : undefined;
	return { version: m.version, serial: m.serial, minLauncher, files };
};

/** "1.2.16" against "1.2.9": true when `have` is at least `need`, number by number */
export const versionAtLeast = (have: string, need: string) => {
	const a = have.split('.').map(n => parseInt(n, 10) || 0);
	const b = need.split('.').map(n => parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return true;
};

/** the newer of two bundles; the first where both are the same version */
export const newerGfx = (a?: GfxBundle, b?: GfxBundle) => (!a ? b : !b ? a : b.serial > a.serial ? b : a);

/**
 * Fetches an offered version into <store>\<version>. `get` hands back the bytes of one of its
 * files. Every file is checked against the offer's size and SHA-256 before it is written, and the
 * folder gets its name only when all of it is there (it is filled beside it first): a broken
 * download never looks like a version. A version that is here already, whole, is not fetched again.
 */
export const fetchGfxBundle = async (
	store: string,
	offer: GfxOffer,
	get: (name: string) => Promise<Buffer>
): Promise<GfxBundle> => {
	const dir = path.join(store, offer.version);
	const have = await readGfxBundle(dir);
	if (
		have &&
		have.serial === offer.serial &&
		have.files.length === offer.files.length &&
		offer.files.every(f => have.files.some(h => h.name === f.name && h.sha256 === f.sha256))
	)
		return have;
	const part = `${dir}.part`;
	await fs.remove(part);
	await fs.ensureDir(part);
	try {
		for (const f of offer.files) {
			const data = await get(f.name);
			if (data.length !== f.size || sha256(data) !== f.sha256)
				throw Error(`${f.name} of ${offer.version} is not what the server's list says`);
			await fs.writeFile(path.join(part, f.name), data);
		}
		await fs.writeJSON(
			path.join(part, 'manifest.json'),
			{ version: offer.version, serial: offer.serial, files: offer.files },
			{ spaces: 1 }
		);
		await fs.remove(dir);
		await fs.rename(part, dir);
	} catch (e) {
		await fs.remove(part).catch(() => undefined);
		throw e;
	}
	const bundle = await readGfxBundle(dir);
	if (!bundle) throw Error(`version ${offer.version} did not arrive whole`);
	return bundle;
};

/**
 * The newest whole version in the store, if there is one. Older versions and what a broken download
 * left behind are cleared away (the game folder has its own copy of what is in use).
 */
export const storedGfxBundle = async (store: string): Promise<GfxBundle | undefined> => {
	let names: string[] = [];
	try {
		names = await fs.readdir(store);
	} catch {
		return undefined;
	}
	let best: GfxBundle | undefined;
	for (const name of names) {
		if (name.endsWith('.part')) continue;
		const b = await readGfxBundle(path.join(store, name));
		if (b && (!best || b.serial > best.serial)) best = b;
	}
	for (const name of names) {
		if (best && path.join(store, name) === best.dir) continue;
		await fs.remove(path.join(store, name)).catch(() => undefined);
	}
	return best;
};

export const gfxPaths = (clientDir: string) => {
	const dir = path.join(clientDir, GFX.folder);
	return {
		dir,
		dll: path.join(dir, GFX.dll),
		ini: path.join(dir, GFX.ini),
		/** where a build placed by hand before the folder existed has them: next to WoW.exe */
		oldDll: path.join(clientDir, GFX.dll),
		oldIni: path.join(clientDir, GFX.ini),
		placed: path.join(clientDir, 'Data', '_packs', GFX.id, 'placed.json'),
		/** the player's settings, set aside before a clean re-install wipes the game folder */
		kept: path.join(clientDir, 'Data', '_packs', GFX.id, GFX.ini)
	};
};

type Placed = { version: string; files: Record<string, string> };

/** `file`: the mod's placed.json in Data\_packs\<id> */
const readPlaced = async (file: string): Promise<Placed | undefined> => {
	try {
		const p = (await fs.readJSON(file)) as Placed | null;
		if (p && typeof p.version === 'string' && p.files && typeof p.files === 'object') return p;
	} catch {
		// nothing placed yet
	}
	return undefined;
};

const fileSum = async (file: string) => {
	try {
		return sha256(await fs.readFile(file));
	} catch {
		return undefined;
	}
};

/** the mod's code: all of a bundle but the settings, which are the player's once written */
const code = (bundle: GfxBundle) => bundle.files.filter(f => f.name !== GFX.ini);

export type GfxState = {
	/** dlls.txt names the DLL in its folder: the game loads the mod from there */
	listed: boolean;
	/**
	 * the layout from before the folder is in use: cmproxy.dll next to WoW.exe, named so in dlls.txt
	 * (a build placed by hand in those days). It is left alone like a foreign build.
	 */
	old: boolean;
	/**
	 * the mod's files in its folder. none: no cmproxy.dll. current: this launcher's, complete.
	 * older: the ones a launcher placed, but not this launcher's (an update is due).
	 * foreign: somebody else's build, or files changed by hand; they are left alone.
	 */
	files: 'none' | 'current' | 'older' | 'foreign';
	/** the version a launcher wrote down when it placed the files, if it did */
	placedVersion?: string;
	/** the player's cmproxy.ini is there (in the folder, or still next to WoW.exe) */
	ini: boolean;
	/** the game folder has ssloader.dll, which reads dlls.txt; without it no DLL of ours is loaded */
	loader: boolean;
};

export const inspectGfx = async (clientDir: string, bundle: GfxBundle): Promise<GfxState> => {
	const p = gfxPaths(clientDir);
	const listed = await dllListed(clientDir, GFX.line);
	const old =
		!!(await statOrNull(p.oldDll))?.isFile() && (await dllListed(clientDir, GFX.dll));
	const ini =
		!!(await statOrNull(p.ini))?.isFile() || !!(await statOrNull(p.oldIni))?.isFile();
	const loader = !!(await statOrNull(path.join(clientDir, 'ssloader.dll')))?.isFile();
	if (!(await statOrNull(p.dll))?.isFile()) return { listed, old, files: 'none', ini, loader };
	const placed = await readPlaced(p.placed);
	let current = true;
	let asPlaced = !!placed;
	for (const f of code(bundle)) {
		const sum = await fileSum(path.join(p.dir, f.name));
		if (sum !== f.sha256) current = false;
		if (placed && placed.files[f.name] !== undefined && placed.files[f.name] !== sum) asPlaced = false;
	}
	// files of an older bundle that this one no longer has do not matter; the DLL decides
	if (placed && placed.files[GFX.dll] !== (await fileSum(p.dll))) asPlaced = false;
	return {
		listed,
		old,
		files: current ? 'current' : asPlaced ? 'older' : 'foreign',
		placedVersion: placed?.version,
		ini,
		loader
	};
};

/**
 * Settings the shipped file has and the player's file lacks are added to the player's file; every
 * value that is there stays (a key pressed in the game is written into this file, and so is what
 * the player changed by hand). Sections and keys are told apart without regard to case, as the
 * mod itself reads them.
 */
export const mergeIni = (have: string, shipped: string) => {
	const eol = have.includes('\r\n') || !have.includes('\n') ? '\r\n' : '\n';
	const lines = have.split(/\r?\n/);
	while (lines.length && !lines[lines.length - 1]?.trim()) lines.pop();
	const section = (line: string) => /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1]?.trim().toLowerCase();
	const key = (line: string) => /^\s*([^;#=\s][^=]*?)\s*=/.exec(line)?.[1]?.toLowerCase();

	// what the player's file has: per section its keys and the line after which a new one goes
	const known = new Map<string, { keys: Set<string>; end: number }>();
	let at: string | undefined;
	lines.forEach((line, i) => {
		const s = section(line);
		if (s !== undefined) {
			at = s;
			if (!known.has(s)) known.set(s, { keys: new Set(), end: i });
			else known.get(s)!.end = i;
			return;
		}
		if (at === undefined) return;
		const k = key(line);
		const entry = known.get(at)!;
		if (k) entry.keys.add(k);
		if (line.trim()) entry.end = i;
	});

	// what is to be added, section by section, in the shipped file's order
	const add = new Map<string, { title: string; lines: string[] }>();
	at = undefined;
	let title = '';
	for (const line of shipped.split(/\r?\n/)) {
		const s = section(line);
		if (s !== undefined) {
			at = s;
			title = line.trim();
			continue;
		}
		const k = at !== undefined ? key(line) : undefined;
		if (at === undefined || !k || known.get(at)?.keys.has(k)) continue;
		if (!add.has(at)) add.set(at, { title, lines: [] });
		const entry = add.get(at)!;
		if (!entry.lines.some(l => key(l) === k)) entry.lines.push(line.trimEnd());
	}
	if (!add.size) return { text: have, added: 0 };

	// from the bottom up, so that the places found above stay right
	let added = 0;
	const inPlace = [...add.entries()]
		.filter(([s]) => known.has(s))
		.sort((a, b) => known.get(b[0])!.end - known.get(a[0])!.end);
	for (const [s, entry] of inPlace) {
		lines.splice(known.get(s)!.end + 1, 0, ...entry.lines);
		added += entry.lines.length;
	}
	for (const [s, entry] of add) {
		if (known.has(s)) continue;
		lines.push(entry.title, ...entry.lines);
		added += entry.lines.length;
	}
	return { text: lines.join(eol) + eol, added };
};

const writeFile = async (file: string, data: Buffer | string) => {
	const tmp = `${file}.tmp`;
	await fs.writeFile(tmp, data);
	await fs.rename(tmp, file);
};

/**
 * What a build from before the folder left next to WoW.exe, once it is no longer the one in use:
 * the player's settings move into the folder (unless the folder has settings already), the DLL,
 * its shaders and its log go. Only files of exactly these names; nothing else is touched.
 */
export const clearOldLayout = async (clientDir: string) => {
	const p = gfxPaths(clientDir);
	const did: string[] = [];
	if ((await statOrNull(p.oldIni))?.isFile() && !(await statOrNull(p.ini))) {
		await fs.ensureDir(p.dir);
		await fs.move(p.oldIni, p.ini);
		did.push(`moved the player's ${GFX.ini} into the folder ${GFX.folder}`);
	}
	let gone = 0;
	for (const name of await fs.readdir(clientDir).catch(() => [] as string[]))
		if (/^cmproxy(\.dll|\.log|_[a-z0-9_]{1,40}\.bin)$/i.test(name)) {
			await fs.remove(path.join(clientDir, name));
			gone++;
		}
	if (gone) did.push(`removed ${gone} files of the old layout next to WoW.exe`);
	return did;
};

/**
 * This launcher's files in the mod's folder: each one that is not there yet or differs. The game
 * must not be running (it holds the DLL open). The settings file is only written when there is
 * none, otherwise it gets the settings it lacks.
 */
export const placeGfx = async (clientDir: string, bundle: GfxBundle) => {
	const did: string[] = [];
	let copied = 0;
	await fs.ensureDir(gfxPaths(clientDir).dir);
	for (const f of code(bundle)) {
		const target = path.join(gfxPaths(clientDir).dir, f.name);
		if ((await fileSum(target)) === f.sha256) continue;
		await writeFile(target, await fs.readFile(path.join(bundle.dir, f.name)));
		copied++;
	}
	if (copied) did.push(`placed ${copied} files of the graphics mod ${bundle.version}`);
	const p = gfxPaths(clientDir);
	const shipped = await fs.readFile(path.join(bundle.dir, GFX.ini), 'utf8');
	if (!(await statOrNull(p.ini)) && (await statOrNull(p.kept))) {
		// the game folder was wiped (a clean re-install): the player's settings come back
		await writeFile(p.ini, await fs.readFile(p.kept));
		did.push(`put the player's ${GFX.ini} back`);
	}
	if (!(await statOrNull(p.ini))) {
		await writeFile(p.ini, shipped);
		did.push(`wrote ${GFX.ini}`);
	} else {
		const merged = mergeIni(await fs.readFile(p.ini, 'utf8'), shipped);
		if (merged.added) {
			await writeFile(p.ini, merged.text);
			did.push(`added ${merged.added} new settings to ${GFX.ini}`);
		}
	}
	const placed: Placed = {
		version: bundle.version,
		files: Object.fromEntries(code(bundle).map(f => [f.name, f.sha256]))
	};
	await fs.ensureDir(path.dirname(p.placed));
	await writeFile(p.placed, JSON.stringify(placed, null, '\t'));
	return did;
};

/**
 * Switches the mod on. Files that are somebody else's build stay as they are and are used
 * (`replace` puts this launcher's in their place); everything else is brought to this launcher's
 * version first.
 */
export const enableGfx = async (clientDir: string, bundle: GfxBundle, replace = false) => {
	const state = await inspectGfx(clientDir, bundle);
	const did: string[] = [];
	// a build from before the folder is in use: it is on already, and it is not ours to replace
	if (state.old && !replace) return did;
	did.push(...(await clearOldLayout(clientDir)));
	if (state.files !== 'current' && (state.files !== 'foreign' || replace))
		did.push(...(await placeGfx(clientDir, bundle)));
	if (await unlistDll(clientDir, GFX.dll)) did.push(`took the old line ${GFX.dll} out of dlls.txt`);
	if (await listDll(clientDir, GFX.line)) did.push(`listed ${GFX.line} in dlls.txt`);
	return did;
};

/**
 * Before a clean re-install, which leaves nothing in the game folder but Data\_packs: the player's
 * settings go there. placeGfx puts them back when the mod is next switched on, or by the check
 * before Play if it was on.
 */
export const keepGfxSettings = async (clientDir: string) => {
	const p = gfxPaths(clientDir);
	const from = (await statOrNull(p.ini))?.isFile()
		? p.ini
		: (await statOrNull(p.oldIni))?.isFile()
		? p.oldIni
		: undefined;
	if (!from) return [];
	await fs.ensureDir(path.dirname(p.kept));
	await writeFile(p.kept, await fs.readFile(from));
	return [`set ${GFX.ini} aside`];
};

/** Switches the mod off: the game no longer loads it. Its files and the player's settings stay. */
export const disableGfx = async (clientDir: string) => {
	const did: string[] = [];
	// wherever it is named: in its folder, or next to WoW.exe as before the folder
	for (const line of [GFX.line, GFX.dll])
		if (await unlistDll(clientDir, line)) did.push(`took ${line} out of dlls.txt`);
	return did;
};

/**
 * Before every start of the game: the folder follows the player's choice. `wish` undefined = the
 * switch was never used: nothing is touched (a build placed by hand runs as its maker left it).
 * On: listed, and files a launcher placed are brought to this launcher's version. A line in
 * dlls.txt without the DLL would only be skipped by the loader, yet it is taken out all the same.
 */
export const guardGfx = async (
	clientDir: string,
	wish: boolean | undefined,
	bundle: GfxBundle | undefined
) => {
	if (wish === undefined) return [];
	if (wish === false) return disableGfx(clientDir);
	// a launcher that does not carry the mod leaves what another one switched on
	if (!bundle) return [];
	return enableGfx(clientDir, bundle);
};
