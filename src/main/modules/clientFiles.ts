import path from 'node:path';

import Logger from 'electron-log/main';

import { SERVER } from '~main/server';

import { httpGet } from './packsCore';
import Preferences from './preferences';
import {
	type Expected,
	describeFailure,
	fetchBytes,
	fetchToFile
} from './updaterCore';

/**
 * Where the update server (website/server/launcher) serves a file of the client download:
 * /file/<client version>/<path>. The server holds one build and ignores the version segment.
 */
export const clientFileUrl = (segments: string[]) =>
	[
		SERVER,
		'file',
		encodeURIComponent(Preferences.data.version ?? 'latest'),
		...segments.map(encodeURIComponent)
	].join('/');

/** The log keeps Node's own error; the panel gets the file and the cause in plain words. */
const failed = (segments: string[], e: unknown) => {
	const name = path.join(...segments);
	Logger.error(`Failed to download ${name}`, e);
	return Error(`Failed to download ${name}: ${describeFailure(e)}`);
};

/**
 * One file of the client into the game folder. updaterCore.ts streams it through a part file
 * named after its hash, continues an earlier part, and moves it into place only with the
 * manifest's SHA1, so a broken download never replaces a good file.
 */
export const downloadClientFile = async (
	segments: string[],
	dest: string,
	expect: Expected,
	onBytes?: (n: number) => void
) => {
	try {
		await fetchToFile(httpGet, clientFileUrl(segments), dest, expect, onBytes);
	} catch (e) {
		throw failed(segments, e);
	}
};

/** One file of the client into memory, e.g. the unchanged WoW.exe the game settings start from. */
export const fetchClientFile = async (segments: string[], signal?: AbortSignal) => {
	try {
		return await fetchBytes(httpGet, clientFileUrl(segments), signal);
	} catch (e) {
		throw failed(segments, e);
	}
};
