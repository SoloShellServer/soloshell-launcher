import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import https from 'node:https';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import fs from 'fs-extra';
import { z } from 'zod';

/**
 * The optional packs of the Mods tab, the part without Electron: what is
 * where in the one client folder, fetching with resume and checksum, switching on and off, and
 * the check before the game starts. packs.ts wires it to the settings and the window;
 * scripts/test-packs.mjs runs it against throwaway folders.
 *
 *   Data\patch-A.mpq ...            the pack is on
 *   Data\_packs\<id>\patch-A.mpq    fetched, off (the client does not look into sub-folders of Data)
 *   Data\_packs\<id>\*.part         an unfinished download
 *   Data\_packs\replaced\           a player's own file that was in the way; never deleted
 *   VanillaHelpers.dll + dlls.txt   only while a pack is on
 *
 * The one rule everything here keeps: a pack archive in Data means the helper DLL is there and
 * listed in dlls.txt. Without the DLL the client rejects every texture with a 1024 side and
 * crashes shortly after the login (0x00449F11, seen on a test client on 2026-10-06). Switching on
 * therefore places the DLL first and the archives last, switching off the other way round, and
 * guardPack restores the rule before every start of the game.
 */

/**
 * The DLL the HD pack cannot run without (github.com/isfir/VanillaHelpers, LGPL-3.0). Pinned
 * here and not taken from the server's list: the client loads it as code, so a new version
 * needs a new launcher, after its audit.
 */
export const HELPER_DLL = {
	name: 'VanillaHelpers.dll',
	version: '1.1.2',
	url: 'https://github.com/isfir/VanillaHelpers/releases/download/v1.1.2/VanillaHelpers.dll',
	size: 254976,
	sha256: '1e74ddf6484c23482550d5f9e5f9d291085c4ac538d3b3ed9d87155521841196'
};
export type HelperDll = typeof HELPER_DLL;

/** Where pack archives may come from: Project Reforged's storage. */
const PACK_HOSTS = ['pub-0f05631d243e4046993fc02ca7be9542.r2.dev'];
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const ARCHIVE_NAME = /^patch-[A-Z]\.mpq$/;
// a second file for the same place in Data waits under a name of its own: patch-T.ultra.mpq
const STORE_NAME = /^patch-[A-Z]\.[a-z0-9-]{1,16}\.mpq$/;
const PART_ID = /^[a-z0-9-]{1,24}$/;

export type PackFile = {
	/** the name the client loads it under, in Data */
	name: string;
	url: string;
	size: number;
	sha256: string;
	etag?: string;
	/** the part of the pack it belongs to; without one it is always part of the pack */
	module?: string;
	/** which choice of that part it belongs to, for a part that offers several */
	option?: string;
	/** its name while it is switched off, when another file of the pack shares `name` */
	store?: string;
};

/**
 * A part of a pack the player can switch: simply on or off, or, with
 * `options`, one of several choices or none. Every file of the pack is fetched whatever is
 * chosen; the choice only says which of them are in Data.
 */
export type PackModule = {
	id: string;
	title: string;
	notes: string;
	/** parts that must be on for this one to work; only parts listed before it */
	requires: string[];
	/** empty: the part is simply on or off */
	options: { id: string; title: string; notes: string }[];
	/** what a player gets who never chose: 'off', 'on', or the id of an option */
	default: string;
};

export type PackDef = {
	id: string;
	title: string;
	notes: string;
	credit: { name: string; url: string };
	conflicts: string[];
	/** none: the pack is one piece, as before launcher 1.2.8 */
	modules: PackModule[];
	files: PackFile[];
};

/** The player's choice per part: 'off', 'on', or the id of an option. */
export type PackChoice = Record<string, string>;

const PackFileSchema = z.object({
	name: z.string().regex(ARCHIVE_NAME),
	url: z.string().max(400),
	size: z.number().int().positive(),
	sha256: z.string().regex(/^[0-9a-f]{64}$/),
	etag: z.string().max(100).optional(),
	module: z.string().regex(PART_ID).optional(),
	option: z.string().regex(PART_ID).optional(),
	store: z.string().regex(STORE_NAME).optional()
});

const PackModuleSchema = z.object({
	id: z.string().regex(PART_ID),
	title: z.string().min(1).max(60),
	notes: z.string().max(300).default(''),
	requires: z.array(z.string().regex(PART_ID)).max(8).default([]),
	options: z
		.array(
			z.object({
				id: z.string().regex(PART_ID),
				title: z.string().min(1).max(40),
				notes: z.string().max(300).default('')
			})
		)
		.max(4)
		.default([]),
	default: z.string().regex(PART_ID).default('on')
});

const PackDefSchema = z.object({
	id: z.string().regex(/^[a-z0-9-]{1,32}$/),
	title: z.string().min(1).max(60),
	notes: z.string().max(300),
	credit: z.object({ name: z.string().max(60), url: z.string().max(200) }),
	conflicts: z.array(z.string().regex(ARCHIVE_NAME)).max(26).default([]),
	modules: z.array(PackModuleSchema).max(24).default([]),
	files: z.array(PackFileSchema).min(1).max(40)
});

/** The file's name in the store (Data\_packs\<id>); its name in Data unless the list says otherwise. */
export const storeName = (f: { name: string; store?: string }) => f.store ?? f.name;

/** What a part can be set to, besides 'off'. */
const partValues = (m: PackModule) =>
	m.options.length ? m.options.map(o => o.id) : ['on'];

/** Why the launcher cannot work with this pack as listed; undefined when it can. */
const defProblem = (def: PackDef) => {
	const stores = def.files.map(storeName);
	if (new Set(stores).size !== stores.length) return 'a file name is listed twice';
	if (def.files.some(f => f.store && !f.store.startsWith(`${f.name.slice(0, -4)}.`)))
		return 'a file is kept under the name of another archive';
	if (def.conflicts.some(c => def.files.some(f => f.name === c)))
		return 'a file is listed as its own conflict';
	const ids = def.modules.map(m => m.id);
	if (new Set(ids).size !== ids.length) return 'a part is listed twice';
	for (const [i, m] of def.modules.entries()) {
		const values = partValues(m);
		if (
			new Set(values).size !== values.length ||
			values.includes('off') ||
			(m.options.length > 0 && values.includes('on'))
		)
			return `part ${m.id}: its options cannot be told apart`;
		if (m.default !== 'off' && !values.includes(m.default))
			return `part ${m.id}: its default is not one of its options`;
		// only parts listed before it, so there is no cycle
		if (m.requires.some(r => !ids.slice(0, i).includes(r)))
			return `part ${m.id}: it requires a part that is not listed before it`;
	}
	for (const f of def.files) {
		if (f.module === undefined) {
			if (f.option !== undefined) return `${f.name}: an option without a part`;
			continue;
		}
		const m = def.modules.find(x => x.id === f.module);
		if (!m) return `${f.name}: its part is not listed`;
		if (!partValues(m).includes(f.option ?? 'on'))
			return `${f.name}: its option is not listed`;
	}
	// two files for the same place in Data: two choices of one part, told apart by their size
	for (const [i, a] of def.files.entries())
		for (const b of def.files.slice(i + 1)) {
			if (a.name !== b.name) continue;
			if (
				!a.module ||
				a.module !== b.module ||
				(a.option ?? 'on') === (b.option ?? 'on')
			)
				return `${a.name}: two files for one place that are not two choices of one part`;
			if (a.size === b.size)
				return `${a.name}: two files of the same size for one place`;
		}
	return undefined;
};

/**
 * What the pack is to consist of: the player's choice where it is a valid one, the default where
 * there is none, and 'off' for a part whose required part is off (the choice itself is not
 * changed by that, so it is back when the required part is).
 */
export const resolveChoice = (
	def: PackDef,
	choice: PackChoice = {},
	/** false: what was picked, whether or not the parts it requires are on (for the window) */
	withRequirements = true
): PackChoice => {
	const out: PackChoice = {};
	for (const m of def.modules ?? []) {
		const picked = choice[m.id];
		const value =
			picked !== undefined && (picked === 'off' || partValues(m).includes(picked))
				? picked
				: m.default;
		out[m.id] =
			withRequirements && m.requires.some(r => out[r] === 'off') ? 'off' : value;
	}
	return out;
};

const isWanted = (f: PackFile, sel: PackChoice) =>
	!f.module || sel[f.module] === (f.option ?? 'on');

/** In Data already, or in the store and checked: it can be part of what the game loads. */
const servableFile = (f: { where: string; verified: boolean }) =>
	f.where === 'active' || (f.where === 'stored' && f.verified);

// a file of the launcher's own server, named relative to its API: pack/hd/patch-V.mpq
const OWN_PATH = /^[a-z0-9-]{1,32}(\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}){1,4}$/;

/**
 * The address a pack file is fetched from, or null when it may not come from there. Besides the
 * hosts above, the launcher's own server (`ownServer`, its API without a trailing slash) may serve
 * archives we make ourselves, such as the HD loading screens with our logo (patch-V.mpq). The list
 * names those by a path relative to the API; the result, saved with the list, is the whole URL.
 */
const fileUrl = (url: string, allowLoopback: boolean, ownServer?: string) => {
	if (ownServer && OWN_PATH.test(url) && !url.includes('..')) return `${ownServer}/${url}`;
	if (ownServer && url.startsWith(`${ownServer}/`) && OWN_PATH.test(url.slice(ownServer.length + 1)))
		return url;
	try {
		const u = new URL(url);
		if (u.protocol === 'https:' && PACK_HOSTS.includes(u.hostname)) return url;
		return allowLoopback && u.protocol === 'http:' && LOOPBACK.test(u.hostname) ? url : null;
	} catch {
		return null;
	}
};

/**
 * The server's packs.json, reduced to what the launcher accepts: archive names only, from the
 * hosts above or the launcher's own server only (this computer too in development builds, for
 * the tests). A pack that breaks a rule is left out whole and named in `refused`.
 */
export const parsePackList = (
	json: unknown,
	{ allowLoopback = false, ownServer }: { allowLoopback?: boolean; ownServer?: string } = {}
) => {
	const packs: PackDef[] = [];
	const refused: string[] = [];
	const list = (json as { packs?: unknown } | null)?.packs;
	for (const raw of Array.isArray(list) ? list : []) {
		const label = String((raw as { id?: unknown } | null)?.id ?? '?').slice(0, 40);
		const parsed = PackDefSchema.safeParse(raw);
		if (!parsed.success) {
			refused.push(`${label}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
			continue;
		}
		const def = parsed.data;
		const problem = defProblem(def);
		const urls = def.files.map(f => fileUrl(f.url, allowLoopback, ownServer));
		if (problem) refused.push(`${label}: ${problem}`);
		else if (urls.some(u => !u))
			refused.push(`${label}: a file comes from a host that is not allowed`);
		else if (packs.some(p => p.id === def.id))
			refused.push(`${label}: listed twice`);
		else
			packs.push({
				...def,
				files: def.files.map((f, i) => ({ ...f, url: urls[i] as string })),
				// the link opens in the player's browser
				credit: {
					name: def.credit.name,
					url: /^https:\/\//.test(def.credit.url) ? def.credit.url : ''
				}
			});
	}
	return { packs, refused };
};

export type PackErrorCode =
	// the author replaced a file; installed packs stay, new installs wait for our list
	| 'changed'
	// a finished download with the wrong checksum; thrown away
	| 'corrupt'
	| 'network'
	| 'space'
	| 'aborted'
	// asked to switch on a pack that is not completely there
	| 'incomplete';

export class PackError extends Error {
	code: PackErrorCode;
	constructor(code: PackErrorCode, message: string) {
		super(message);
		this.name = 'PackError';
		this.code = code;
	}
}

export const packPaths = (clientDir: string, id: string) => ({
	data: path.join(clientDir, 'Data'),
	store: path.join(clientDir, 'Data', '_packs', id),
	replaced: path.join(clientDir, 'Data', '_packs', 'replaced'),
	dll: path.join(clientDir, HELPER_DLL.name),
	dllsTxt: path.join(clientDir, 'dlls.txt')
});

/**
 * Checksums already computed, so 9.8 GB are not read again at every startup. Keyed by pack and
 * file name, valid while size and modification time are unchanged; a rename keeps both, so an
 * entry holds for the file in Data and in the store alike.
 */
export type HashCache = Record<
	string,
	{ size: number; mtimeMs: number; sha256: string }
>;

const statOrNull = (file: string) => fs.stat(file).catch(() => null);

export const sha256File = async (
	file: string,
	onBytes?: (n: number) => void,
	signal?: AbortSignal
) => {
	const hash = crypto.createHash('sha256');
	const stream = createReadStream(file, { highWaterMark: 4 << 20 });
	const stop = () => stream.destroy(Error('Stopped'));
	if (signal?.aborted) stop();
	signal?.addEventListener('abort', stop, { once: true });
	try {
		for await (const chunk of stream) {
			hash.update(chunk as Buffer);
			onBytes?.((chunk as Buffer).length);
		}
	} finally {
		signal?.removeEventListener('abort', stop);
	}
	return hash.digest('hex');
};

const isVerified = (
	cache: HashCache,
	key: string,
	file: { size: number; sha256: string },
	stat: { size: number; mtimeMs: number }
) => {
	const c = cache[key];
	return (
		!!c &&
		c.sha256 === file.sha256 &&
		c.size === stat.size &&
		c.mtimeMs === stat.mtimeMs
	);
};

// ---------------------------------------------------------------------------------------------
// dlls.txt (website/client-overlay/ssloader/ssloader.c reads it: one DLL per line, # and ; are
// comments). Only our one line is ever added or taken out; a player's own lines stay as they are.

const isHelperLine = (line: string) =>
	line.trim().toLowerCase() === HELPER_DLL.name.toLowerCase();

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

export const helperListed = async (clientDir: string) =>
	(await readDlls(path.join(clientDir, 'dlls.txt'))).lines.some(isHelperLine);

const listHelper = async (clientDir: string) => {
	const file = path.join(clientDir, 'dlls.txt');
	const d = await readDlls(file);
	if (d.lines.some(isHelperLine)) return false;
	while (d.lines.length && !d.lines[d.lines.length - 1]?.trim()) d.lines.pop();
	d.lines.push(HELPER_DLL.name);
	await writeDlls(file, d);
	return true;
};

const unlistHelper = async (clientDir: string) => {
	const file = path.join(clientDir, 'dlls.txt');
	const d = await readDlls(file);
	if (!d.lines.some(isHelperLine)) return false;
	await writeDlls(file, { ...d, lines: d.lines.filter(l => !isHelperLine(l)) });
	return true;
};

// ---------------------------------------------------------------------------------------------
// What is on the disk

export type FileState = {
	/** its name in Data */
	name: string;
	/** its name in the store; what tells two choices for one place apart */
	store: string;
	/** the part and the choice of it this file belongs to ('on' for a part without options) */
	module?: string;
	option: string;
	/** it belongs to what the player chose */
	wanted: boolean;
	size: number;
	/** where a file of exactly the pinned size is; Data wins when it is in both */
	where: 'active' | 'stored' | 'none';
	/** its checksum is known to be right */
	verified: boolean;
	/** bytes of an unfinished download */
	partial: number;
	/** Data holds a file of this name that is not one of the pack's: moved aside when switching on */
	blocked: boolean;
};

export type PackState = {
	files: FileState[];
	/** the DLL with the pinned checksum next to WoW.exe, and its line in dlls.txt */
	helper: { present: boolean; listed: boolean };
	/** the choice this state was read for, every part named */
	choice: PackChoice;
	/** every file there with a known-good checksum, wherever it is */
	complete: boolean;
	/**
	 * The choice can be switched on: every file of the chosen parts is in Data already, or in the
	 * store with a known-good checksum. (What the game loads anyway needs no second look; without
	 * this a lost checksum list would switch an installed pack off.)
	 */
	usable: boolean;
	/** no part is chosen: there is nothing to switch on */
	empty: boolean;
	/** how many of the pack's archives the client would load */
	active: number;
	/** exactly the chosen archives in Data, DLL in place: the client runs the pack as chosen */
	on: boolean;
	/** an archive in Data without the DLL: the client would crash */
	unsafe: boolean;
	bytesHave: number;
	bytesTotal: number;
};

const helperPresent = async (file: string, helper: HelperDll) => {
	const stat = await statOrNull(file);
	if (!stat?.isFile() || stat.size !== helper.size) return false;
	return (await sha256File(file)) === helper.sha256;
};

export const inspectPack = async (
	def: PackDef,
	clientDir: string,
	cache: HashCache,
	helper: HelperDll = HELPER_DLL,
	choice?: PackChoice
): Promise<PackState> => {
	const p = packPaths(clientDir, def.id);
	const sel = resolveChoice(def, choice);
	const files: FileState[] = [];
	for (const f of def.files) {
		const store = storeName(f);
		const key = `${def.id}/${store}`;
		const active = await statOrNull(path.join(p.data, f.name));
		const stored = await statOrNull(path.join(p.store, store));
		const part = await statOrNull(path.join(p.store, `${store}.part`));
		const hit =
			active?.isFile() && active.size === f.size
				? { where: 'active' as const, stat: active }
				: stored?.isFile() && stored.size === f.size
				? { where: 'stored' as const, stat: stored }
				: null;
		files.push({
			name: f.name,
			store,
			module: f.module,
			option: f.option ?? 'on',
			wanted: isWanted(f, sel),
			size: f.size,
			where: hit?.where ?? 'none',
			verified: !!hit && isVerified(cache, key, f, hit.stat),
			partial: hit ? 0 : Math.min(part?.size ?? 0, f.size),
			// the other choice for this place is the pack's own and goes back into the store
			blocked:
				!!active &&
				!(
					active.isFile() &&
					def.files.some(x => x.name === f.name && x.size === active.size)
				)
		});
	}
	const present = await helperPresent(p.dll, helper);
	const listed = await helperListed(clientDir);
	const active = files.filter(f => f.where === 'active').length;
	const wanted = files.filter(f => f.wanted);
	return {
		files,
		helper: { present, listed },
		choice: sel,
		complete: files.every(f => f.where !== 'none' && f.verified),
		usable: wanted.every(servableFile),
		empty: wanted.length === 0,
		active,
		on:
			present &&
			listed &&
			wanted.length > 0 &&
			files.every(f => (f.where === 'active') === f.wanted),
		unsafe: active > 0 && !(present && listed),
		bytesHave: files.reduce(
			(n, f) => n + (f.where !== 'none' ? f.size : f.partial),
			0
		),
		bytesTotal: files.reduce((n, f) => n + f.size, 0)
	};
};

// ---------------------------------------------------------------------------------------------
// Fetching

/** What a download needs from an HTTP response; httpGet below is the one in use. */
export type FetchLike = (
	url: string,
	init?: {
		headers?: Record<string, string>;
		signal?: AbortSignal;
		/** how long the transfer may deliver nothing; httpGet's own limit is IDLE_MS */
		idleMs?: number;
	}
) => Promise<{
	ok: boolean;
	status: number;
	headers: { get: (name: string) => string | null };
	body: NodeJS.ReadableStream;
}>;

export type FetchProgress = {
	/** the file in progress */
	name: string;
	phase: 'download' | 'verify';
	/** bytes of the whole pack that are there, and its size */
	done: number;
	total: number;
};

/** A transfer that delivers nothing for this long counts as broken off; it is continued later. */
const IDLE_MS = 45_000;

/**
 * GET over node's own http(s), not node-fetch: node-fetch 2 pipes the response on without its
 * errors, so a connection that breaks off mid-file leaves the download waiting for ever. Here a
 * broken or silent connection ends the body with an error, and the part on disk is continued.
 */
export const httpGet: FetchLike = (url, init = {}) =>
	new Promise((resolve, reject) => {
		const visit = (target: string, hops: number) => {
			const u = new URL(target);
			const req = (u.protocol === 'https:' ? https : http).get(
				u,
				{ headers: init.headers, signal: init.signal },
				res => {
					const status = res.statusCode ?? 0;
					const to = res.headers.location;
					if ([301, 302, 303, 307, 308].includes(status) && to) {
						res.resume();
						const next = new URL(to, u);
						if (hops >= 5 || (u.protocol === 'https:' && next.protocol !== 'https:'))
							return reject(Error(`Refused redirect to ${next.origin}`));
						return visit(next.href, hops + 1);
					}
					resolve({
						ok: status >= 200 && status < 300,
						status,
						headers: {
							get: name => {
								const v = res.headers[name.toLowerCase()];
								return Array.isArray(v) ? v.join(', ') : v ?? null;
							}
						},
						body: res
					});
				}
			);
			req.setTimeout(init.idleMs ?? IDLE_MS, () =>
				req.destroy(Error('No data from the server'))
			);
			req.on('error', reject);
		};
		visit(url, 0);
	});

const cleanEtag = (v: string | null) =>
	v ? v.replace(/^W\//, '').replace(/"/g, '') : '';

// Only our own signal: node reports a connection the server dropped as "aborted" as well.
const isAbort = (_e: unknown, signal?: AbortSignal) => !!signal?.aborted;

/**
 * One file into `part`, continuing what is already there. Nothing is fetched when the host no
 * longer serves the pinned file: its ETag or its length tells before the first byte arrives.
 */
const download = async (
	file: { url: string; size: number; etag?: string },
	part: string,
	fetch: FetchLike,
	onBytes: (n: number) => void,
	signal?: AbortSignal
) => {
	let have = (await statOrNull(part))?.size ?? 0;
	if (have > file.size) {
		await fs.remove(part);
		have = 0;
	}
	if (have === file.size) return;

	let r;
	try {
		r = await fetch(file.url, {
			headers: have ? { Range: `bytes=${have}-` } : {},
			signal
		});
	} catch (e) {
		if (isAbort(e, signal)) throw new PackError('aborted', 'Stopped.');
		throw new PackError('network', 'The download server did not respond.');
	}
	// a response that is not read must not keep its connection open
	const refuse = (code: PackErrorCode, message: string) => {
		(r.body as { destroy?: () => void }).destroy?.();
		return new PackError(code, message);
	};
	// the piece on disk no longer fits anything the host has: start over next time
	if (r.status === 416) {
		await fs.remove(part);
		throw refuse('network', 'The download has to start over.');
	}
	if (!r.ok) throw refuse('network', `The download server said ${r.status}.`);

	const etag = cleanEtag(r.headers.get('etag'));
	const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(r.headers.get('content-range') ?? '');
	const length = Number(r.headers.get('content-length') ?? NaN);
	const whole = r.status === 206 ? Number(range?.[2] ?? NaN) : length;
	if ((file.etag && etag && etag !== file.etag) || (!isNaN(whole) && whole !== file.size))
		throw refuse('changed', 'This file was replaced by its author.');

	// 200 to a Range request: the host sent everything from the start
	const append = r.status === 206 && Number(range?.[1]) === have;
	if (have && !append && r.status === 206)
		throw refuse('network', 'The download server sent the wrong part.');
	if (!append) onBytes(-have);

	r.body.on('data', (c: Buffer) => onBytes(c.length));
	try {
		await pipeline(r.body, fs.createWriteStream(part, { flags: append ? 'a' : 'w' }));
	} catch (e) {
		if (isAbort(e, signal)) throw new PackError('aborted', 'Stopped.');
		throw new PackError('network', 'The connection broke off.');
	}
	const size = (await statOrNull(part))?.size ?? 0;
	if (size > file.size) await fs.remove(part);
	if (size !== file.size)
		throw new PackError('network', 'The connection broke off.');
};

/**
 * Bytes per second over the last few seconds of a download, for the progress line. Fed with
 * the time and the bytes that are there; `rate` is undefined until a second has been measured.
 */
export const createSpeedMeter = (windowMs = 5000) => {
	let samples: { time: number; bytes: number }[] = [];
	return {
		add: (time: number, bytes: number) => {
			const last = samples[samples.length - 1];
			// fewer bytes than before: a file was started over, the old samples say nothing
			if (last && bytes < last.bytes) samples = [];
			samples.push({ time, bytes });
			// keep the window as long as it can be: drop the oldest while the next is old enough
			while (samples.length > 2 && time - (samples[1]?.time ?? time) >= windowMs)
				samples.shift();
		},
		reset: () => {
			samples = [];
		},
		rate: () => {
			const first = samples[0];
			const last = samples[samples.length - 1];
			if (!first || !last || last.time - first.time < 1000) return undefined;
			return ((last.bytes - first.bytes) * 1000) / (last.time - first.time);
		}
	};
};

export type FetchOptions = {
	fetch?: FetchLike;
	signal?: AbortSignal;
	onProgress?: (p: FetchProgress) => void;
	/** free bytes on the client's drive, if known */
	freeBytes?: number;
	helper?: HelperDll;
	/** the player's choice: its files are fetched first */
	choice?: PackChoice;
};

/** Bytes still to fetch, the DLL not counted. */
export const missingBytes = (state: PackState) =>
	state.files.reduce(
		(n, f) => n + (f.where === 'none' ? f.size - f.partial : 0),
		0
	);

/**
 * Brings every file of the pack into the folder, checked: takes over what is already there with
 * the right checksum (in Data or in the store, e.g. a pack installed by hand), fetches the rest
 * into the store. Switches nothing on. Safe to call again after any interruption.
 */
export const fetchPack = async (
	def: PackDef,
	clientDir: string,
	cache: HashCache,
	{
		fetch = httpGet,
		signal,
		onProgress,
		freeBytes,
		helper = HELPER_DLL,
		choice
	}: FetchOptions = {}
) => {
	const p = packPaths(clientDir, def.id);
	await fs.ensureDir(p.store);

	const state = await inspectPack(def, clientDir, cache, helper, choice);
	const need = missingBytes(state);
	if (freeBytes !== undefined && need + (64 << 20) > freeBytes)
		throw new PackError(
			'space',
			`Not enough disk space: ${Math.ceil(need / 1e9)} GB are needed.`
		);

	let done = state.bytesHave;
	const total = state.bytesTotal;
	const report = (name: string, phase: FetchProgress['phase']) =>
		onProgress?.({ name, phase, done, total });

	// The DLL first: without it none of the rest can be switched on.
	const storedDll = path.join(p.store, helper.name);
	if (!(await helperPresent(storedDll, helper))) {
		if (await helperPresent(p.dll, helper)) await fs.copy(p.dll, storedDll);
		else {
			report(helper.name, 'download');
			const part = `${storedDll}.part`;
			await fs.remove(part);
			await download(helper, part, fetch, () => undefined, signal);
			if ((await sha256File(part)) !== helper.sha256) {
				await fs.remove(part);
				throw new PackError('corrupt', `${helper.name} arrived damaged.`);
			}
			await fs.rename(part, storedDll);
		}
	}

	// what the player chose first: the pack can be switched on while the rest is still arriving
	const order = [...def.files].sort(
		(a, b) =>
			Number(isWanted(b, state.choice)) - Number(isWanted(a, state.choice))
	);
	for (const f of order) {
		const store = storeName(f);
		const key = `${def.id}/${store}`;
		const s = state.files.find(x => x.store === store);
		if (!s) continue;
		const part = path.join(p.store, `${store}.part`);

		// A file of the right size whose checksum nobody has looked at yet.
		if (s.where !== 'none' && !s.verified) {
			const file =
				s.where === 'active' ? path.join(p.data, f.name) : path.join(p.store, store);
			report(store, 'verify');
			let sum;
			try {
				sum = await sha256File(file, undefined, signal);
			} catch (e) {
				if (isAbort(e, signal)) throw new PackError('aborted', 'Stopped.');
				throw e;
			}
			if (sum === f.sha256) {
				const stat = await fs.stat(file);
				cache[key] = { size: stat.size, mtimeMs: stat.mtimeMs, sha256: sum };
				continue;
			}
			// Same size, different content: a damaged copy. Ours in the store is deleted; one in
			// Data is kept, but out of the way, or it would count as this file for ever.
			if (s.where === 'stored') await fs.remove(file);
			else
				await moveAside(file, p.replaced).catch(() => {
					throw new PackError(
						'corrupt',
						`${f.name} in Data is damaged. Close the game and try again.`
					);
				});
			done -= f.size;
		} else if (s.where !== 'none') continue;

		report(store, 'download');
		let last = 0;
		await download(
			f,
			part,
			fetch,
			n => {
				done += n;
				const now = Date.now();
				if (now - last < 250) return;
				last = now;
				report(store, 'download');
			},
			signal
		);

		report(store, 'verify');
		let sum;
		try {
			sum = await sha256File(part, undefined, signal);
		} catch (e) {
			if (isAbort(e, signal)) throw new PackError('aborted', 'Stopped.');
			throw e;
		}
		if (sum !== f.sha256) {
			await fs.remove(part);
			throw new PackError('corrupt', `${store} arrived damaged and was discarded.`);
		}
		const target = path.join(p.store, store);
		await fs.remove(target);
		await fs.rename(part, target);
		const stat = await fs.stat(target);
		cache[key] = { size: stat.size, mtimeMs: stat.mtimeMs, sha256: sum };
		report(store, 'download');
	}
};

// ---------------------------------------------------------------------------------------------
// Switching

/** Moves a player's file out of the way, keeping it: replaced\<name>, then <name>.2, .3 ... */
const moveAside = async (file: string, replaced: string) => {
	await fs.ensureDir(replaced);
	const base = path.basename(file);
	let target = path.join(replaced, base);
	for (let n = 2; await fs.pathExists(target); n++)
		target = path.join(replaced, `${base}.${n}`);
	await fs.rename(file, target);
	return target;
};

/** The DLL next to WoW.exe and its line in dlls.txt, from the copy in the store. */
const placeHelper = async (
	def: PackDef,
	clientDir: string,
	helper: HelperDll,
	did: string[]
) => {
	const p = packPaths(clientDir, def.id);
	if (!(await helperPresent(p.dll, helper))) {
		const stored = path.join(p.store, helper.name);
		if (!(await helperPresent(stored, helper))) return false;
		if (await fs.pathExists(p.dll))
			did.push(`moved another ${helper.name} to ${await moveAside(p.dll, p.replaced)}`);
		const tmp = `${p.dll}.tmp`;
		await fs.copy(stored, tmp);
		await fs.rename(tmp, p.dll);
		did.push(`placed ${helper.name}`);
	}
	if (await listHelper(clientDir)) did.push(`listed ${helper.name} in dlls.txt`);
	return true;
};

/**
 * Switches a fetched pack on, as chosen: afterwards exactly the files of the chosen parts are in
 * Data, the others in the store. It also changes the parts of a pack that is already on. The
 * game must not be running. Order: DLL, its line, then the archives - stopped anywhere in
 * between, no archive is in Data without the DLL. Returns what was done, for the log.
 */
export const enablePack = async (
	def: PackDef,
	clientDir: string,
	cache: HashCache,
	helper: HelperDll = HELPER_DLL,
	choice?: PackChoice
) => {
	const p = packPaths(clientDir, def.id);
	const state = await inspectPack(def, clientDir, cache, helper, choice);
	if (!state.usable)
		throw new PackError('incomplete', 'The pack is not completely downloaded.');
	// nothing chosen: there is nothing the DLL would be needed for
	if (state.empty) return disablePack(def, clientDir, helper);

	const did: string[] = [];
	if (!(await placeHelper(def, clientDir, helper, did)))
		throw new PackError('incomplete', `${helper.name} is missing.`);

	for (const name of def.conflicts) {
		const file = path.join(p.data, name);
		if (await fs.pathExists(file))
			did.push(`moved ${name} to ${await moveAside(file, p.replaced)}`);
	}
	// What is not chosen leaves Data first: it may hold the place of a file that is.
	for (const f of state.files) {
		if (f.wanted || f.where !== 'active') continue;
		await fs.ensureDir(p.store);
		const stored = path.join(p.store, f.store);
		await fs.remove(stored);
		await fs.rename(path.join(p.data, f.name), stored);
		did.push(`switched ${f.store} off`);
	}
	for (const f of state.files) {
		if (!f.wanted) continue;
		const active = path.join(p.data, f.name);
		const stored = path.join(p.store, f.store);
		if (f.where === 'active') {
			// the same file a second time in the store: Data has the one in use
			await fs.remove(stored);
			continue;
		}
		if (f.blocked)
			did.push(`moved another ${f.name} to ${await moveAside(active, p.replaced)}`);
		await fs.rename(stored, active);
		did.push(`switched ${f.store} on`);
	}
	return did;
};

/**
 * Switches a pack off and keeps its files: archives back into the store
 * first, then the line and the DLL. Every archive of the pinned size counts, verified or not.
 */
export const disablePack = async (
	def: PackDef,
	clientDir: string,
	helper: HelperDll = HELPER_DLL
) => {
	const p = packPaths(clientDir, def.id);
	const did: string[] = [];
	for (const f of def.files) {
		const active = path.join(p.data, f.name);
		const stat = await statOrNull(active);
		if (!stat?.isFile() || stat.size !== f.size) continue;
		await fs.ensureDir(p.store);
		const stored = path.join(p.store, storeName(f));
		await fs.remove(stored);
		await fs.rename(active, stored);
		did.push(`switched ${storeName(f)} off`);
	}
	if (await unlistHelper(clientDir)) did.push(`took ${helper.name} out of dlls.txt`);
	// only our own DLL; another version is the player's
	if (await helperPresent(p.dll, helper)) {
		const stored = path.join(p.store, helper.name);
		if (!(await helperPresent(stored, helper))) {
			await fs.ensureDir(p.store);
			await fs.remove(stored);
			await fs.rename(p.dll, stored);
		} else await fs.remove(p.dll);
		did.push(`removed ${helper.name}`);
	}
	return did;
};

/** Switches the pack off and frees its space; the unfinished downloads go too. */
export const removePack = async (
	def: PackDef,
	clientDir: string,
	cache: HashCache,
	helper: HelperDll = HELPER_DLL
) => {
	const did = await disablePack(def, clientDir, helper);
	const { store } = packPaths(clientDir, def.id);
	await fs.remove(store);
	// Data\_packs itself, unless something else is in it (a player's file moved aside)
	await fs.rmdir(path.dirname(store)).catch(() => undefined);
	for (const f of def.files) delete cache[`${def.id}/${storeName(f)}`];
	did.push('removed the downloaded files');
	return did;
};

/**
 * The nearest choice the folder can serve right now: a part whose chosen files are not all here
 * keeps the choice that is in Data, or is off.
 */
const servable = (def: PackDef, state: PackState): PackChoice => {
	const out: PackChoice = {};
	for (const m of def.modules ?? []) {
		const of = (value: string) =>
			state.files.filter(f => f.module === m.id && f.option === value);
		const want = state.choice[m.id] ?? 'off';
		if (want === 'off' || of(want).every(servableFile)) {
			out[m.id] = want;
			continue;
		}
		out[m.id] =
			partValues(m).find(
				v => of(v).length > 0 && of(v).every(f => f.where === 'active')
			) ?? 'off';
	}
	return resolveChoice(def, out);
};

/**
 * Before every start of the game. Brings the folder to what the player chose where that takes no
 * download (a rename is instant), and then makes sure of the rule: no pack archive in Data
 * without the DLL. `wish` undefined = the player never used the switch (a pack installed by
 * hand): only the rule is enforced then. Returns what was changed, for the log.
 */
export const guardPack = async (
	def: PackDef,
	clientDir: string,
	cache: HashCache,
	wish: boolean | undefined,
	helper: HelperDll = HELPER_DLL,
	choice?: PackChoice
) => {
	const did: string[] = [];
	let state = await inspectPack(def, clientDir, cache, helper, choice);
	// A chosen part that is not here yet (its download is still open) must not take the whole
	// pack out of the game: for this start that part stays as the folder has it.
	if (wish === true && !state.usable)
		state = await inspectPack(def, clientDir, cache, helper, servable(def, state));
	const sel = state.choice;

	if (wish === true && state.on) {
		const p = packPaths(clientDir, def.id);
		for (const name of def.conflicts) {
			const file = path.join(p.data, name);
			if (await fs.pathExists(file))
				did.push(`moved ${name} to ${await moveAside(file, p.replaced)}`);
		}
	} else if (wish === true && state.usable && !state.empty) {
		try {
			did.push(...(await enablePack(def, clientDir, cache, helper, sel)));
		} catch (e) {
			// e.g. the DLL is gone from the store too: the game starts without the pack
			did.push(`could not switch the pack on: ${e instanceof Error ? e.message : e}`);
			did.push(...(await disablePack(def, clientDir, helper)));
		}
	}
	// chosen off, or chosen on while not all of it is there: never a part of the set
	else if (state.active && wish !== undefined)
		did.push(...(await disablePack(def, clientDir, helper)));

	if (did.length) state = await inspectPack(def, clientDir, cache, helper, sel);
	if (state.unsafe) {
		// the DLL from the store if it is there; otherwise the client starts without the pack
		if (!(await placeHelper(def, clientDir, helper, did)))
			did.push(...(await disablePack(def, clientDir, helper)));
	}
	return did;
};

// ---------------------------------------------------------------------------------------------
// A mod that is one DLL next to WoW.exe: DXVK
//
//   <client>\d3d9.dll                      the mod is on (the game loads it instead of the system's)
//   Data\_packs\<id>\<version>\d3d9.dll   fetched, kept for switching on again without a download
//   Data\_packs\<id>\d3d9.dll             the same, where launcher 1.2.3 and 1.2.4 kept it
//   Data\_packs\replaced\                  another d3d9.dll that was in the way; never deleted
//
// The mod comes in versions (DXVK_VERSIONS) of which the player picks one. A file of any of them
// next to WoW.exe is ours: switching to the other version replaces it, switching off removes it.
//
// Like the helper DLL above this is code the game loads, so file, source and checksums are fixed
// here and not taken from the server (the server only says whether the mod may be offered).

/**
 * DXVK, the official release (github.com/doitsujin/dxvk, zlib licence): Direct3D 9 on Vulkan.
 * Measured 2026-10-06 in the test client (Stormwind, HD pack on, 2560x1440, 8x multisampling,
 * render distance 2000): 2.21 GB of address space in use instead of 3.07 GB, same picture.
 * Since DXVK 2.0 the shadow copies of textures of 32-bit Direct3D 9 games live in memory-mapped
 * files and are unmapped while unused; that is where the room comes from. 3.x needs Vulkan 1.4.
 * This is the version a player gets who never picked one.
 */
export const DXVK = {
	id: 'dxvk',
	version: '3.1.1',
	url: 'https://github.com/doitsujin/dxvk/releases/download/v3.1.1/dxvk-3.1.1.tar.gz',
	archiveSize: 18041512,
	archiveSha256: '40565b4a724aadc4433fa4e010b4b23916d9b1f1baeee64e17186db94f54e608',
	/** the 32-bit build inside the archive; the game is a 32-bit program */
	member: 'dxvk-3.1.1/x32/d3d9.dll',
	name: 'd3d9.dll',
	size: 7856142,
	sha256: '265888c31ca78dffa290c39cb7e50bfb02762590e41927906e46fb32f01497fa'
};
export type DllMod = typeof DXVK;

/**
 * The last release of the 2.x line (2025-08-30). The DXVK 3.0 notes tell owners of AMD Radeon
 * RX 5000 and RX 6000 cards on Windows to stay on 2.x (3.x works there, but slowly). Measured
 * 2026-10-06 at the same spot as 3.1.1: 2.17 GB versus 2.18 GB, the same picture.
 * 2.7 needs VK_KHR_maintenance5, which AMD's Windows driver for RX 400/500 and Vega lacks.
 */
export const DXVK_2: DllMod = {
	id: 'dxvk',
	version: '2.7.1',
	url: 'https://github.com/doitsujin/dxvk/releases/download/v2.7.1/dxvk-2.7.1.tar.gz',
	archiveSize: 10310666,
	archiveSha256: 'd85ce7c79f57ecd765aaa1b9e7007cb875e6fde9f6d331df799bce73d513ce87',
	member: 'dxvk-2.7.1/x32/d3d9.dll',
	name: 'd3d9.dll',
	size: 4493326,
	sha256: '00ecd422b3b12e9d3b309785f3f19431405389d80eb4a37018ebc63e2d87d900'
};

/** What the player can pick from, the default first. */
export const DXVK_VERSIONS: DllMod[] = [DXVK, DXVK_2];

/** The version of that name; the default for none or one this launcher does not know. */
export const dxvkVersion = (version?: string): DllMod =>
	DXVK_VERSIONS.find(m => m.version === version) ?? DXVK;

/**
 * One file out of a .tar.gz, in memory. Reads plain ustar headers (name and prefix), which is
 * all a release archive of a few megabytes needs; no long-name extensions.
 */
export const tarMember = (gz: Buffer, member: string): Buffer | null => {
	const tar = zlib.gunzipSync(gz);
	const text = (from: number, to: number) =>
		tar.toString('utf8', from, to).split('\0')[0] ?? '';
	for (let off = 0; off + 512 <= tar.length; ) {
		const name = text(off, off + 100);
		if (!name) break;
		const prefix = text(off + 345, off + 500);
		const size = parseInt(text(off + 124, off + 136).trim() || '0', 8) || 0;
		const type = tar[off + 156];
		if (
			(prefix ? `${prefix}/${name}` : name) === member &&
			(type === 0x30 || type === 0)
		)
			return off + 512 + size <= tar.length
				? tar.subarray(off + 512, off + 512 + size)
				: null;
		off += 512 + Math.ceil(size / 512) * 512;
	}
	return null;
};

export const modPaths = (clientDir: string, mod: DllMod) => {
	const root = path.join(clientDir, 'Data', '_packs', mod.id);
	return {
		store: path.join(root, mod.version),
		stored: path.join(root, mod.version, mod.name),
		/** where launcher 1.2.3 and 1.2.4 kept the one version they knew */
		legacy: path.join(root, mod.name),
		active: path.join(clientDir, mod.name),
		replaced: path.join(clientDir, 'Data', '_packs', 'replaced')
	};
};

// The window asks several times a second while a download is running: the checksum of an unchanged
// file (same size, same time) is not computed again.
const seen = new Map<string, { size: number; mtimeMs: number; sha256: string }>();
const isFile = async (file: string, want: { size: number; sha256: string }) => {
	const stat = await statOrNull(file);
	if (!stat?.isFile() || stat.size !== want.size) return false;
	const hit = seen.get(file);
	if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs)
		return hit.sha256 === want.sha256;
	const sum = await sha256File(file);
	seen.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, sha256: sum });
	return sum === want.sha256;
};

/** The fetched copy of this version, wherever it is. */
const storedCopy = async (clientDir: string, mod: DllMod) => {
	const p = modPaths(clientDir, mod);
	for (const file of [p.stored, p.legacy]) if (await isFile(file, mod)) return file;
	return undefined;
};

export type ModState = {
	/** this version's file is in the store */
	stored: boolean;
	/** this version's file is next to WoW.exe: the game uses it */
	active: boolean;
	/** another version of ours is next to WoW.exe instead: which one */
	other?: string;
	/** a file of that name next to WoW.exe that is not one of ours (another tool's) */
	foreign: boolean;
	/** bytes of an unfinished download of the archive */
	partial: number;
};

export const inspectMod = async (
	clientDir: string,
	mod: DllMod = DXVK,
	/** all versions of this mod, to tell ours from another tool's file */
	family: DllMod[] = DXVK_VERSIONS
): Promise<ModState> => {
	const p = modPaths(clientDir, mod);
	const active = await isFile(p.active, mod);
	let other: string | undefined;
	if (!active)
		for (const m of family)
			if (m.version !== mod.version && (await isFile(p.active, m))) other = m.version;
	return {
		stored: !!(await storedCopy(clientDir, mod)),
		active,
		other,
		foreign: !active && !other && (await fs.pathExists(p.active)),
		partial: Math.min(
			(await statOrNull(path.join(p.store, 'archive.part')))?.size ?? 0,
			mod.archiveSize
		)
	};
};

/**
 * Fetches the release archive, checks it, takes the one DLL out of it and checks that too.
 * Switches nothing on. Safe to call again after an interruption (the download continues).
 */
export const fetchMod = async (
	clientDir: string,
	{
		mod = DXVK,
		fetch = httpGet,
		signal,
		onBytes
	}: {
		mod?: DllMod;
		fetch?: FetchLike;
		signal?: AbortSignal;
		/** bytes of the archive that are there, after each piece */
		onBytes?: (have: number) => void;
	} = {}
) => {
	const p = modPaths(clientDir, mod);
	if (await storedCopy(clientDir, mod)) return;
	await fs.ensureDir(p.store);
	const part = path.join(p.store, 'archive.part');
	let have = (await statOrNull(part))?.size ?? 0;
	let last = 0;
	await download(
		{ url: mod.url, size: mod.archiveSize },
		part,
		fetch,
		n => {
			have += n;
			const now = Date.now();
			if (now - last < 250) return;
			last = now;
			onBytes?.(have);
		},
		signal
	);
	onBytes?.(mod.archiveSize);
	const discard = async (what: string) => {
		await fs.remove(part);
		return new PackError('corrupt', `${what} arrived damaged and was discarded.`);
	};
	if ((await sha256File(part)) !== mod.archiveSha256)
		throw await discard(`DXVK ${mod.version}`);
	let dll: Buffer | null = null;
	try {
		dll = tarMember(await fs.readFile(part), mod.member);
	} catch {
		// not a gzip file after all
	}
	if (
		!dll ||
		dll.length !== mod.size ||
		crypto.createHash('sha256').update(dll).digest('hex') !== mod.sha256
	)
		throw await discard(mod.name);
	const tmp = `${p.stored}.tmp`;
	await fs.writeFile(tmp, dll);
	await fs.rename(tmp, p.stored);
	seen.delete(p.stored);
	await fs.remove(part);
};

/**
 * Switches a fetched DLL mod on. The game must not be running (it holds the file open).
 * Another version of ours in that place is replaced; another tool's file is moved aside.
 */
export const enableMod = async (
	clientDir: string,
	mod: DllMod = DXVK,
	family: DllMod[] = DXVK_VERSIONS
) => {
	const p = modPaths(clientDir, mod);
	const state = await inspectMod(clientDir, mod, family);
	const did: string[] = [];
	if (state.active) return did;
	const from = await storedCopy(clientDir, mod);
	if (!from) throw new PackError('incomplete', `${mod.name} is not downloaded.`);
	if (state.foreign)
		did.push(`moved another ${mod.name} to ${await moveAside(p.active, p.replaced)}`);
	const tmp = `${p.active}.tmp`;
	await fs.copy(from, tmp);
	await fs.rename(tmp, p.active);
	// two versions of the same size written within one tick of the file clock would look alike
	seen.delete(p.active);
	did.push(
		state.other ? `placed ${mod.name} in place of version ${state.other}` : `placed ${mod.name}`
	);
	return did;
};

/**
 * Switches it off: removes our file next to WoW.exe, whichever version it is. Another tool's
 * d3d9.dll is the player's and stays.
 */
export const disableMod = async (
	clientDir: string,
	mod: DllMod = DXVK,
	family: DllMod[] = DXVK_VERSIONS
) => {
	const p = modPaths(clientDir, mod);
	const did: string[] = [];
	const state = await inspectMod(clientDir, mod, family);
	if (state.active || state.other) {
		await fs.remove(p.active);
		seen.delete(p.active);
		did.push(`removed ${mod.name}`);
	}
	return did;
};

/**
 * Before every start of the game: the folder follows the player's choice where that takes no
 * download. `wish` undefined = the switch was never used: nothing is touched.
 */
export const guardMod = async (
	clientDir: string,
	wish: boolean | undefined,
	mod: DllMod = DXVK,
	family: DllMod[] = DXVK_VERSIONS
) => {
	const state = await inspectMod(clientDir, mod, family);
	if (wish === true && state.stored && !state.active)
		return enableMod(clientDir, mod, family);
	if (wish === false && (state.active || state.other))
		return disableMod(clientDir, mod, family);
	return [];
};

/**
 * Whether Windows has the 32-bit Vulkan loader, which graphics drivers install. Without it DXVK
 * cannot work at all. With it the card may still be too old for the Vulkan version DXVK needs;
 * that only shows when the game starts.
 */
export const vulkanLoaderPresent = async () => {
	if (process.platform !== 'win32') return true;
	const root = process.env.SystemRoot ?? 'C:\\Windows';
	for (const dir of ['SysWOW64', 'System32'])
		if (await fs.pathExists(path.join(root, dir, 'vulkan-1.dll'))) return true;
	return false;
};
