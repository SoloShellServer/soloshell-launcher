import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';

import type { FetchLike } from './packsCore';
import { UnsignedError, fetchSigned } from './signature';

/**
 * The installed launcher's own update, the part without Electron (selfUpdate.ts wires it to
 * electron-updater): the installer electron-updater downloaded is installed only when it is the
 * one the SIGNED update feed names - its version and SHA-512 from latest.yml with
 * latest.yml.sig (signature.ts). electron-updater's own check compares with an unsigned latest.yml
 * from the same server, which a server in someone else's hands could change along with the file.
 */
export const checkUpdateFile = async (
	get: FetchLike,
	server: string,
	version: string,
	file: string
) => {
	const yml = (await fetchSigned(get, `${server}/update/latest.yml`)).toString('utf8');
	// the top-level fields electron-builder writes: `version: 1.4.0` and `sha512: <base64>`
	const signedVersion = /^version:[ \t]*['"]?([^'"\s]+)['"]?[ \t]*$/m.exec(yml)?.[1];
	const sha512 = /^sha512:[ \t]*['"]?([A-Za-z0-9+/=]+)['"]?[ \t]*$/m.exec(yml)?.[1];
	if (!signedVersion || !sha512)
		throw new UnsignedError('the signed update feed names no version or checksum');
	if (signedVersion !== version)
		throw new UnsignedError(`the signed update feed is for ${signedVersion}, the download is ${version}`);
	const hash = crypto.createHash('sha512');
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
	if (hash.digest('base64') !== sha512)
		throw new UnsignedError('the downloaded installer is not the one the signed update feed names');
};
