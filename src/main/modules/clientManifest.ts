import crypto from 'node:crypto';
import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { clientFileUrl } from './clientFiles';
import { httpGet } from './packsCore';
import Preferences from './preferences';
import { isPlainName } from './safePath';
import { UnsignedError, fetchSigned } from './signature';

/*
 * The client manifest (website/scripts/build-client.mjs): every file of the client download with
 * its SHA1 and size. The updater compares the game folder with it, and the game settings take the
 * unchanged WoW.exe only when it is the one it names. It is used only with a valid signature
 * (signature.ts) and only when every name in it is a plain file name (safePath.ts).
 */

export type ManifestEntry =
	| { type: 'file'; name: string; hash: string; size: number; version?: number }
	| { type: 'dir'; name: string; files: ManifestEntry[]; tags?: string[] }
	| { type: 'del'; name: string }
	/** files patched inside an MPQ; our server never sends them, and this launcher refuses them */
	| { type: 'mpq'; name: string };

export type FetchedManifest = {
	root: Extract<ManifestEntry, { type: 'dir' }>;
	/** tells a new build: the same digest, the same manifest */
	digest: string;
};

export type ManifestResult =
	| { ok: true; manifest: FetchedManifest }
	/** `unsigned`: why its signature or its content was refused; without it the server did not respond */
	| { ok: false; unsigned?: string };

const SHA1 = /^[0-9a-f]{40}$/i;

/** Why the tree cannot be used, or null. The root alone has no name. */
const treeProblem = (entry: unknown, isRoot = false): string | null => {
	if (!entry || typeof entry !== 'object') return 'it holds an entry that is not an object';
	const e = entry as Record<string, unknown>;
	if (!isRoot && !isPlainName(e.name)) return `it names "${String(e.name)}", which is not a plain file name`;
	switch (e.type) {
		case 'file':
			if (typeof e.hash !== 'string' || !SHA1.test(e.hash)) return `"${e.name}" has no SHA-1`;
			if (!Number.isSafeInteger(e.size) || (e.size as number) < 0) return `"${e.name}" has no size`;
			if (e.version !== undefined && typeof e.version !== 'number')
				return `"${e.name}" has an odd version`;
			return null;
		case 'dir': {
			if (!Array.isArray(e.files)) return `"${e.name}" has no file list`;
			if (e.tags !== undefined && (!Array.isArray(e.tags) || e.tags.some(t => typeof t !== 'string')))
				return `"${e.name}" has odd tags`;
			for (const child of e.files) {
				const problem = treeProblem(child);
				if (problem) return problem;
			}
			return null;
		}
		case 'del':
		case 'mpq':
			return null;
		default:
			return `it holds an entry of the unknown kind "${String(e.type)}"`;
	}
};

/**
 * The server's manifest, kept as manifest.json for the Addons tab (it reads which addons come
 * with the client). `timeoutMs` limits the whole request; without it httpGet's own idle limit ends
 * a server that goes silent.
 */
export const fetchManifest = async (timeoutMs?: number): Promise<ManifestResult> => {
	let raw: Buffer;
	try {
		raw = await fetchSigned(
			httpGet,
			clientFileUrl(['manifest.json']),
			timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
		);
	} catch (e) {
		if (e instanceof UnsignedError) {
			Logger.error(`The client manifest of the update server is refused: ${e.message}`);
			return { ok: false, unsigned: e.message };
		}
		Logger.error('The client manifest could not be fetched from the update server', e);
		return { ok: false };
	}
	let manifest: { root?: unknown };
	try {
		manifest = JSON.parse(raw.toString('utf8'));
	} catch {
		Logger.error('The client manifest of the update server is not JSON');
		return { ok: false, unsigned: 'it is not JSON' };
	}
	const root = manifest.root as Record<string, unknown> | undefined;
	const problem = root?.type !== 'dir' ? 'it has no root folder' : treeProblem(root, true);
	if (problem) {
		Logger.error(`The client manifest of the update server is refused: ${problem}`);
		return { ok: false, unsigned: problem };
	}
	await fs
		.outputJSON(path.join(Preferences.userDataDir, 'manifest.json'), manifest)
		.catch(e => Logger.warn('Could not keep manifest.json for the Addons tab', e));
	return {
		ok: true,
		manifest: {
			root: root as FetchedManifest['root'],
			digest: crypto.createHash('sha1').update(raw).digest('hex')
		}
	};
};
