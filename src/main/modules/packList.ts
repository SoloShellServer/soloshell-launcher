import Logger from 'electron-log/main';

import { type FetchLike, type PackDef, parsePackList } from './packsCore';
import { fetchSigned } from './signature';

/**
 * The definitions of these packs - files, sizes, SHA-256 - from pack-list.json, only with its
 * signature (signature.ts, made on the build PC by website/scripts/build-launcher-lists.mts).
 * packs.json only says WHICH packs are offered. Without a valid signature no pack is offered;
 * what is installed stays known from the launcher's saved list (packs.ts).
 */
export const signedPackDefs = async (
	get: FetchLike,
	server: string,
	ids: string[],
	allowLoopback: boolean
): Promise<PackDef[]> => {
	let signed: PackDef[];
	try {
		const raw = await fetchSigned(get, `${server}/pack-list.json`);
		signed = parsePackList(JSON.parse(raw.toString('utf8')), { allowLoopback, ownServer: server }).packs;
	} catch (e) {
		Logger.warn(`The pack list is refused, no pack is offered: ${e instanceof Error ? e.message : e}`);
		return [];
	}
	return ids.flatMap(id => {
		const def = signed.find(d => d.id === id);
		if (!def) Logger.warn(`Pack "${id}" is not in the signed pack list, it is not offered`);
		return def ? [def] : [];
	});
};
