import Logger from 'electron-log/main';

import type { TocData } from '~common/schemas';

import type { CollectionFile } from './addonsCore';
import type { FetchLike } from './packsCore';
import { isPlainName } from './safePath';
import { UnsignedError, fetchSigned } from './signature';

/*
 * What the Addons tab takes from our server, only signed (since 1.4.1; signature.ts, made on the
 * build PC by website/scripts/build-launcher-lists.mts): the catalog - the git addons with our
 * patches, and the classic collection - and each collection addon's file list. A list without a
 * valid signature is not used: the tab then offers nothing from the server, and what is
 * installed stays as it is.
 */

export type GitCatalogEntry = {
	name: string;
	git: string;
	branch?: string;
	/** the catalog's own name and description, shown instead of the .toc's */
	title?: string;
	notes?: string;
	/** our own changes to the addon, a unified diff (addonPatch.ts) */
	patch?: string;
};

/** The classic collection (website/scripts/build-addon-collection.mjs). */
export type Collection = {
	source: { repo: string; commit: string; label: string };
	addons: {
		folder: string;
		entry: string;
		toc: TocData;
		files: number;
		size: number;
		hash: string;
	}[];
};
export type CollectionAddon = Collection['addons'][number];

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Only entries whose folder is one plain name (safePath.ts) become addons of the tab: a folder
 * name from the server never reaches outside Interface\AddOns.
 */
const plainFolders = <T>(entries: unknown, folderOf: (entry: T) => unknown): T[] => {
	if (!Array.isArray(entries)) return [];
	return entries.filter((entry: T) => {
		const folder = entry && typeof entry === 'object' ? folderOf(entry) : undefined;
		if (isPlainName(folder)) return true;
		Logger.warn(`The addon catalog names the folder "${String(folder)}", which is left out`);
		return false;
	});
};

/** catalog.json with its signature; nothing from it when that is missing or does not hold. */
export const fetchCatalog = async (
	get: FetchLike,
	server: string
): Promise<{ git: GitCatalogEntry[]; collection: Collection | null }> => {
	try {
		const json = JSON.parse((await fetchSigned(get, `${server}/catalog.json`)).toString('utf8')) as {
			git?: unknown;
			collection?: Collection | null;
		} | null;
		const collection =
			json?.collection && typeof json.collection === 'object'
				? { ...json.collection, addons: plainFolders<CollectionAddon>(json.collection.addons, a => a.folder) }
				: null;
		return { git: plainFolders<GitCatalogEntry>(json?.git, e => e.name), collection };
	} catch (e) {
		if (e instanceof UnsignedError) Logger.error(`The addon catalog is refused: ${why(e)}`);
		else Logger.error('The addon catalog could not be fetched', e);
		return { git: [], collection: null };
	}
};

/** A collection addon's file list (addon/<folder>/manifest.json), only with its signature. */
export const fetchCollectionFiles = async (get: FetchLike, server: string, folder: string) => {
	const raw = await fetchSigned(get, `${server}/addon/${encodeURIComponent(folder)}/manifest.json`);
	const files = JSON.parse(raw.toString('utf8')) as unknown;
	if (!Array.isArray(files)) throw new UnsignedError('the file list is not a list');
	return files as CollectionFile[];
};
