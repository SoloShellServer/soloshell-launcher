import crypto from 'node:crypto';
import path from 'node:path';

import fs from 'fs-extra';

import type { FetchLike } from './packsCore';
// with its extension: scripts/test-addon-downloads.mjs loads this file in plain Node, unbundled
import { insideRel } from './safePath.ts';

/**
 * What the Addons tab fetches from our own server, the part without Electron
 * (scripts/test-addon-downloads.mjs runs it against a host that breaks off):
 * the catalog, a collection addon's file list and its files.
 *
 * The GET is handed in, as in updaterCore.ts: addons.ts passes packsCore's
 * httpGet, whose body ends with an error when the connection breaks or goes
 * silent. node-fetch 2 without its `timeout`, in use here before, pipes the
 * response on without its errors: the tab stayed on "Checking…" and an addon
 * on its progress bar for ever. Its `timeout` would not do here either, it
 * limits the whole body, and one file of the collection has several MB.
 */

/** Our server sends a list at once: silent for this long, it is not there. */
const LIST_IDLE_MS = 15_000;

export const collectionUrl = (server: string, folder: string, rel: string) =>
	[
		server,
		'addon',
		encodeURIComponent(folder),
		...rel.split(/[\\/]+/).map(encodeURIComponent)
	].join('/');

/** The whole response; without `body` when the server said 4xx/5xx. */
const read = async (
	get: FetchLike,
	url: string,
	idleMs?: number
): Promise<{ status: number; body?: Buffer }> => {
	const r = await get(url, { idleMs });
	if (!r.ok) {
		// a response that is not read must not keep its connection open
		(r.body as { destroy?: () => void }).destroy?.();
		return { status: r.status };
	}
	const chunks: Buffer[] = [];
	try {
		for await (const c of r.body) chunks.push(c as Buffer);
	} catch (e) {
		// node's word for a connection that was dropped or, mid-response, went
		// silent; in the addon's row it would read as if the player had
		// stopped the download
		if (e instanceof Error && e.message === 'aborted')
			throw Error('The connection broke off');
		throw e;
	}
	return { status: r.status, body: Buffer.concat(chunks) };
};

/**
 * A list from our server as JSON. `ok` false is the server's own no (a server
 * from before the collection has no catalog.json); a connection that fails,
 * breaks or goes silent rejects.
 */
export const getJson = async (get: FetchLike, url: string) => {
	const { status, body } = await read(get, url, LIST_IDLE_MS);
	return {
		ok: !!body,
		status,
		json: body ? (JSON.parse(body.toString('utf8')) as unknown) : undefined
	};
};

/**
 * Runs fn over items, at most `limit` at a time. After the first failure no
 * new item starts, and it only throws once every running one has finished,
 * so nothing writes into a folder the caller is about to clean up.
 */
const pool = async <T>(
	items: T[],
	limit: number,
	fn: (item: T) => Promise<void>
) => {
	let next = 0;
	let failed = false;
	const results = await Promise.allSettled(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (!failed && next < items.length) {
				try {
					await fn(items[next++]);
				} catch (e) {
					failed = true;
					throw e;
				}
			}
		})
	);
	const failure = results.find(r => r.status === 'rejected');
	if (failure) throw (failure as PromiseRejectedResult).reason;
};

/** One line of a collection addon's manifest.json. */
export type CollectionFile = { path: string; hash: string; size: number };

/**
 * Fetches a collection addon's files into `staging`, each checked against its
 * SHA-1; onFile reports every file that is there. Rejects when one does not
 * arrive whole - what is in `staging` then is the caller's to remove.
 */
export const stageFiles = (
	get: FetchLike,
	urlOf: (rel: string) => string,
	files: CollectionFile[],
	staging: string,
	onFile?: () => void
) =>
	pool(files, 6, async f => {
		const { status, body } = await read(get, urlOf(f.path));
		if (!body) throw Error(`HTTP ${status} for ${f.path}`);
		const hash = crypto
			.createHash('sha1')
			.update(body)
			.digest('hex')
			.toUpperCase();
		if (hash !== f.hash)
			throw Error(
				`${f.path} arrived damaged (SHA-1 ${hash}, expected ${f.hash})`
			);
		// a name of the list that is not a plain file name stops the addon (safePath.ts)
		const dest = insideRel(staging, f.path);
		await fs.ensureDir(path.dirname(dest));
		await fs.writeFile(dest, body);
		onFile?.();
	});
