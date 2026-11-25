import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

/**
 * Where the 1.12 WoW.exe keeps the strings it shows on the login screen (file offsets): the
 * version ("1.12.1", six characters) and the build number (four digits) eight bytes before it.
 */
const FIELDS = { version: [0x437c04, 6], build: [0x437bfc, 4] } as const;

/**
 * The client of a folder as it names itself, "1.12.1 (5875)": only the two strings are read, not
 * the whole exe. undefined without a WoW.exe or when it cannot be read.
 */
export const readClientVersion = async (clientDir?: string) => {
	if (!clientDir) return undefined;
	const exe = path.join(clientDir, 'WoW.exe');
	let handle: number | undefined;
	try {
		handle = await fs.open(exe, 'r');
		const text = async ([at, length]: readonly [number, number]) => {
			const bytes = Buffer.alloc(length);
			const { bytesRead } = await fs.read(handle!, bytes, 0, length, at);
			return bytes.subarray(0, bytesRead).toString('latin1');
		};
		const name = `${await text(FIELDS.version)} (${await text(FIELDS.build)})`;
		Logger.log(`The client names itself ${name}`);
		return name;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
			Logger.warn(`Could not read the client version from ${exe}`, e);
		return undefined;
	} finally {
		if (handle !== undefined) await fs.close(handle).catch(() => undefined);
	}
};
