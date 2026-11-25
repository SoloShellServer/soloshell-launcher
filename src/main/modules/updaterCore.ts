import path from 'node:path';
import crypto from 'node:crypto';
import { readdir, rename } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import fs from 'fs-extra';

import type { FetchLike } from './packsCore';

/**
 * The client updater's transfers, the part without Electron
 * (scripts/test-updater-downloads.mjs runs it against a host that breaks off).
 *
 * The GET is handed in: updater.ts passes packsCore's httpGet, whose body ends
 * with an error when the connection breaks or goes silent. node-fetch 2, in use
 * here before, pipes the response on without its errors and left such a
 * download on "Downloading ..." for ever. Handed in and not imported, because
 * plain Node, which runs the tests, resolves no relative import without its
 * file extension.
 *
 * A file that did not arrive whole stays next to its target as
 * `<dest>.<first 8 of its SHA1>.part` and is continued with a Range request
 * the next time, as packsCore's download does for the packs. The manifest pins
 * no ETag, so two rules keep bytes of two server builds out of one file: the
 * part carries the hash of the manifest it was started for, so another build
 * of the file starts another part, and nothing is moved into place before its
 * SHA1 is the manifest's.
 */

/** What the manifest says about a file: its SHA1 in hex and its size in bytes. */
export type Expected = { hash: string; size: number };

const SHA1 = /^[0-9a-f]{40}$/i;
const PART_NAME = /^.+\.[0-9a-f]{8}\.part$/i;

/** The unfinished download of `name` in the build where its SHA1 is `hash`. */
export const partName = (name: string, hash: string) =>
	`${name}.${hash.slice(0, 8).toUpperCase()}.part`;

/** A file name of the form above: ours, never a file of the client or the player. */
export const isPartName = (name: string) => PART_NAME.test(name);

/**
 * How long the move into place waits for a file another program holds open: a
 * virus scanner looking at the fresh part, a WoW, a tool that reads the MPQs.
 * On 2026-10-27 a new patch-S.mpq arrived whole and stayed a part,
 * because something had the old file open at that moment.
 */
export const LOCK_WAIT_MS = 10_000;

// what Windows returns for a rename while another program has one of the files open
const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES']);

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The part over the file in one rename, so the old file stays whole until the
 * new one takes its place (fs-extra's move deleted it first). While another
 * program has one of the two open, Windows refuses: the rename is tried again,
 * at gaps growing to a second, for `waitMs`; then that refusal is the error.
 */
const moveIntoPlace = async (part: string, dest: string, waitMs: number) => {
	const until = Date.now() + waitMs;
	for (let gap = 100; ; gap = Math.min(2 * gap, 1000)) {
		try {
			return await rename(part, dest);
		} catch (e) {
			if (!LOCKED.has(codeOf(e) ?? '') || Date.now() + gap > until) throw e;
		}
		await sleep(gap);
	}
};

const CLOSE_AND_RETRY = 'Close WoW and any tool that reads the game files, then click Retry';
// the causes a player can do something about, by the code of Node's error
const PLAIN: Record<string, string> = {
	EBUSY: `another program has the file open. ${CLOSE_AND_RETRY}`,
	EPERM: `Windows refuses to write the file: another program has it open, or it is read-only. ${CLOSE_AND_RETRY}`,
	EACCES: `Windows refuses to write the file: another program has it open, or it is read-only. ${CLOSE_AND_RETRY}`,
	ENOSPC: 'the disk is full',
	ECONNREFUSED: 'the update server is not responding',
	ENOTFOUND: "the update server's address is not found",
	EAI_AGAIN: "the update server's address is not found",
	ECONNRESET: 'the connection broke off. Retry continues where it stopped',
	ERR_STREAM_PREMATURE_CLOSE: 'the connection broke off. Retry continues where it stopped',
	ETIMEDOUT: 'the connection timed out. Retry continues where it stopped'
};

/**
 * Why a download failed, in plain words, for the panel's "Failed to download
 * <file>: ". Up to 1.2.19 the panel showed only that much, and the cause was
 * in the log alone. Since 1.2.20 the panel shows the real cause.
 */
export const describeFailure = (e: unknown) => {
	const code = codeOf(e);
	if (code && PLAIN[code]) return `${PLAIN[code]} (${code})`;
	return e instanceof Error ? e.message : String(e);
};

// a response that is not read must not keep its connection open
const drop = (r: { body: NodeJS.ReadableStream }) =>
	(r.body as { destroy?: () => void }).destroy?.();

const open = async (get: FetchLike, url: string, signal?: AbortSignal) => {
	const r = await get(url, { signal });
	if (r.ok) return r;
	drop(r);
	// get does not reject a 4xx/5xx - the server's error text would otherwise
	// land in the client as the file's content
	throw Error(`HTTP ${r.status} for ${url}`);
};

const sizeOf = async (file: string) =>
	(await fs.stat(file).catch(() => null))?.size;

const sha1File = async (file: string) => {
	const hash = crypto.createHash('sha1');
	for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 << 20 }))
		hash.update(chunk as Buffer);
	return hash.digest('hex').toUpperCase();
};

/**
 * Other unfinished downloads of the same file: `<dest>.part` of launchers up to
 * 1.2.0 and the parts of other builds. Nothing can complete them any more.
 */
const dropOtherParts = async (dest: string, keep: string) => {
	const dir = path.dirname(dest);
	const base = path.basename(dest).toLowerCase();
	for (const name of await fs.readdir(dir)) {
		const lower = name.toLowerCase();
		if (!lower.startsWith(`${base}.`) || lower === keep.toLowerCase()) continue;
		const rest = lower.slice(base.length);
		if (rest === '.part' || /^\.[0-9a-f]{8}\.part$/.test(rest))
			await fs.remove(path.join(dir, name)).catch(() => undefined);
	}
};

/**
 * The bytes from `have` on into `part`. A server without ranges responds with 200
 * with the whole file, which then starts over. onBytes counts what is in the
 * part: the bytes already there once it is sure they are continued, then each
 * chunk - so it never runs backwards and ends at the file's size.
 */
const transfer = async (
	get: FetchLike,
	url: string,
	part: string,
	have: number,
	size: number,
	onBytes?: (n: number) => void
) => {
	const r = await get(url, {
		headers: have ? { Range: `bytes=${have}-` } : {}
	});
	const refuse = (message: string) => {
		drop(r);
		return Error(message);
	};
	// the server's file ends before this part does, so it is another file
	if (r.status === 416) {
		await fs.remove(part);
		throw refuse(`HTTP 416 for ${url} from byte ${have}, the part is discarded`);
	}
	if (!r.ok) throw refuse(`HTTP ${r.status} for ${url}`);

	const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(
		r.headers.get('content-range') ?? ''
	);
	const length = Number(r.headers.get('content-length') ?? NaN);
	const whole = r.status === 206 ? Number(range?.[2] ?? NaN) : length;
	// not the file of this manifest: told before the first byte is taken
	if (!isNaN(whole) && whole !== size)
		throw refuse(`${url} has ${whole} bytes, the manifest says ${size}`);

	const append = r.status === 206 && Number(range?.[1]) === have;
	if (r.status === 206 && !append)
		throw refuse(`${url} was sent from the wrong byte, asked for ${have}`);

	if (onBytes) {
		if (append && have) onBytes(have);
		r.body.on('data', (c: Buffer) => onBytes(c.length));
	}
	await pipeline(r.body, fs.createWriteStream(part, { flags: append ? 'a' : 'w' }));

	const got = (await sizeOf(part)) ?? 0;
	if (got > size) await fs.remove(part);
	if (got !== size)
		throw Error(`${url} ended at ${got} of ${size} bytes`);
};

/**
 * Streams one file to disk through its part, so a 2 GB MPQ never sits in
 * memory whole and a broken download never replaces a good file. A transfer
 * that breaks off leaves the part for the next call to continue; a part that
 * cannot be this file (too long, refused by the server, wrong SHA1 when
 * finished) is deleted, and the next call starts at byte 0. onBytes reports
 * the bytes that are there for the progress bar. A file another program holds
 * open is waited for up to `waitMs`; after that the whole part stays, and the
 * next call only checks and moves it.
 */
export const fetchToFile = async (
	get: FetchLike,
	url: string,
	dest: string,
	expect: Expected,
	onBytes?: (n: number) => void,
	waitMs = LOCK_WAIT_MS
) => {
	// the hash becomes part of a file name
	if (!SHA1.test(expect.hash) || !Number.isSafeInteger(expect.size) || expect.size < 0)
		throw Error(`The manifest has no usable hash and size for ${url}`);
	const part = partName(dest, expect.hash);

	// before the request, so that nothing waits between the response and reading it
	await fs.ensureDir(path.dirname(dest));
	await dropOtherParts(dest, path.basename(part));

	let have = await sizeOf(part);
	if (have !== undefined && have > expect.size) {
		await fs.remove(part);
		have = undefined;
	}
	// all of it arrived, only the check or the move was missing
	if (have === expect.size) onBytes?.(have);
	else await transfer(get, url, part, have ?? 0, expect.size, onBytes);

	const sum = await sha1File(part);
	if (sum !== expect.hash.toUpperCase()) {
		await fs.remove(part);
		throw Error(`${url} arrived with SHA1 ${sum}, the manifest says ${expect.hash}`);
	}
	await moveIntoPlace(part, dest, waitMs);
};

/**
 * Removes the parts in one folder that no download will continue: every
 * `<name>.<8 hex>.part` not named in `keep`. The updater's verify calls it for
 * each folder of the manifest with the parts of the files it found missing or
 * changed there, so a part goes when its file left the manifest, changed once
 * more or arrived another way. Returns the names it removed.
 */
export const sweepParts = async (dir: string, keep: string[]) => {
	const wanted = new Set(keep.map(k => k.toLowerCase()));
	const removed: string[] = [];
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (!entry.isFile() || !isPartName(entry.name)) continue;
		if (wanted.has(entry.name.toLowerCase())) continue;
		await fs.remove(path.join(dir, entry.name));
		removed.push(entry.name);
	}
	return removed;
};

/**
 * One file into memory: the manifest, WoW.exe, a file that goes into an MPQ.
 * `signal` limits the whole request, for the check behind Play.
 */
export const fetchBytes = async (
	get: FetchLike,
	url: string,
	signal?: AbortSignal
) => {
	const r = await open(get, url, signal);
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const c of r.body) {
		chunks.push(c as Buffer);
		size += c.length;
	}
	const data = new ArrayBuffer(size);
	const bytes = new Uint8Array(data);
	let at = 0;
	for (const c of chunks) {
		bytes.set(c, at);
		at += c.length;
	}
	return data;
};
