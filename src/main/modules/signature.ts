import crypto from 'node:crypto';

import { RELEASE_KEYS, type ReleaseKey } from './releaseKeys';
import type { FetchLike } from './packsCore';
import { fetchBytes } from './updaterCore';

/*
 * The lists that decide what lands on the player's PC - the client manifest (every game file,
 * WoW.exe and its DLLs among them), the launcher's update feed and the graphics mod's offer - come
 * with a signature beside them (<url>.sig, scripts/release-sign.mjs). It is made on the build PC
 * with a key no server holds; a list without a valid one is not used, so even a server in someone
 * else's hands cannot hand the players a program of its own.
 */

export class UnsignedError extends Error {}

const keyId = (raw: Buffer) => crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);

const publicKey = (k: ReleaseKey) =>
	crypto.createPublicKey({
		key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(k.ed25519, 'base64').toString('base64url') },
		format: 'jwk'
	});

/** Throws UnsignedError unless sigFile is a valid signature of body by one of the keys. */
export const checkSignature = (
	body: Uint8Array,
	sigFile: Uint8Array,
	keys: readonly ReleaseKey[] = RELEASE_KEYS
) => {
	let sig: { v?: unknown; key?: unknown; sig?: unknown };
	try {
		sig = JSON.parse(Buffer.from(sigFile).toString('utf8'));
	} catch {
		throw new UnsignedError('its signature is unreadable');
	}
	// the id is computed from the key itself, so a wrong id in the key list cannot mislead
	const key = keys.find(k => keyId(Buffer.from(k.ed25519, 'base64')) === sig.key);
	if (!key) throw new UnsignedError(`it is signed with a key this launcher does not know (${String(sig.key)})`);
	if (typeof sig.sig !== 'string') throw new UnsignedError('its signature is unreadable');
	if (!crypto.verify(null, body, publicKey(key), Buffer.from(sig.sig, 'base64')))
		throw new UnsignedError('its signature does not match');
};

/**
 * A list from our server together with <url>.sig, as bytes; rejects with UnsignedError when the
 * signature is missing or does not hold, and as fetchBytes does when the server is not there.
 */
export const fetchSigned = async (get: FetchLike, url: string, signal?: AbortSignal) => {
	const body = new Uint8Array(await fetchBytes(get, url, signal));
	let sigFile: Uint8Array;
	try {
		sigFile = new Uint8Array(await fetchBytes(get, `${url}.sig`, signal));
	} catch (e) {
		throw new UnsignedError(`the server sends no signature for it (${e instanceof Error ? e.message : e})`);
	}
	checkSignature(body, sigFile);
	return Buffer.from(body);
};
