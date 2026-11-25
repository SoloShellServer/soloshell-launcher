import crypto from 'node:crypto';
import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

/** What is known about one file: its SHA1, and the time and size it had when that was taken. */
type Known = [sha1: string, mtimeMs: number, size?: number];

type Stored = { dir: string; files: Record<string, Known> };

/** Keys are relative paths in one spelling: Windows ignores case and slash direction. */
const keyOf = (rel: string) => rel.replace(/\\/g, '/').toLowerCase();

const sha1Of = async (file: string) => {
	const hash = crypto.createHash('sha1');
	for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 << 20 }))
		hash.update(chunk as Buffer);
	return hash.digest('hex').toUpperCase();
};

/**
 * The SHA1s of the client's files, so a check of the whole client reads only what changed since
 * the last one. A file counts as unchanged while its modification time and size are the ones
 * stored with its hash. The store belongs to one game folder: pointed at another one, it starts
 * empty.
 *
 * Launchers up to 1.2.29 kept the hashes in cache.json, nested by folder; its entries are taken
 * over once (their sizes unknown, so the time alone decides for them), then that file goes.
 */
export class ClientHashes {
	#files: Record<string, Known> = {};
	#dir = '';
	#changed = false;

	constructor(
		private readonly file: string,
		private readonly legacyFile?: string
	) {}

	async open(clientDir: string) {
		const dir = path.resolve(clientDir).toLowerCase();
		if (this.#dir === dir) return;
		this.#dir = dir;
		this.#files = {};
		this.#changed = false;
		const stored = (await fs.readJSON(this.file).catch(() => null)) as Stored | null;
		if (stored?.dir === dir && stored.files) {
			this.#files = stored.files;
			return;
		}
		if (stored || !this.legacyFile) return;
		const legacy = await fs.readJSON(this.legacyFile).catch(() => null);
		if (!legacy || typeof legacy !== 'object') return;
		this.#takeOver(legacy, []);
		this.#changed = true;
		Logger.log(`Took ${Object.keys(this.#files).length} file hashes over from cache.json`);
		await fs.remove(this.legacyFile).catch(() => undefined);
	}

	/** cache.json: { Data: { "patch-9.mpq": { "0": SHA1, "1": mtime } } }, nested by folder */
	#takeOver(node: Record<string, unknown>, at: string[]) {
		const sha1 = node['0'];
		const mtime = node['1'];
		if (at.length && typeof sha1 === 'string' && typeof mtime === 'number')
			this.#files[keyOf(at.join('/'))] = [sha1.toUpperCase(), mtime];
		for (const [name, child] of Object.entries(node))
			if (name !== '0' && name !== '1' && child && typeof child === 'object')
				this.#takeOver(child as Record<string, unknown>, [...at, name]);
	}

	/**
	 * The SHA1 of a client file (relative path), from the store while the file is unchanged, or
	 * read anew. undefined when there is no such file.
	 */
	async sha1(clientDir: string, rel: string) {
		const full = path.join(clientDir, rel);
		const stat = await fs.stat(full).catch(() => null);
		if (!stat) {
			this.forget(rel);
			return undefined;
		}
		if (stat.isDirectory()) throw Error(`"${rel}" is a folder where the client has a file`);
		const known = this.#files[keyOf(rel)];
		if (known && known[1] === stat.mtimeMs && (known[2] === undefined || known[2] === stat.size))
			return known[0];
		const sha1 = await sha1Of(full);
		this.#files[keyOf(rel)] = [sha1, stat.mtimeMs, stat.size];
		this.#changed = true;
		return sha1;
	}

	/** A file that was just written with a known SHA1: stored without reading it again. */
	async written(clientDir: string, rel: string, sha1: string) {
		const stat = await fs.stat(path.join(clientDir, rel)).catch(() => null);
		if (!stat) return this.forget(rel);
		this.#files[keyOf(rel)] = [sha1.toUpperCase(), stat.mtimeMs, stat.size];
		this.#changed = true;
	}

	/** After a clean re-install emptied the folder. */
	clear() {
		this.#files = {};
		this.#changed = true;
	}

	forget(rel: string) {
		const prefix = `${keyOf(rel)}/`;
		for (const key of Object.keys(this.#files))
			if (key === keyOf(rel) || key.startsWith(prefix)) {
				delete this.#files[key];
				this.#changed = true;
			}
	}

	async save() {
		if (!this.#changed || !this.#dir) return;
		await fs.outputJSON(this.file, { dir: this.#dir, files: this.#files } satisfies Stored);
		this.#changed = false;
	}
}
