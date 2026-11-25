import Logger from 'electron-log/main';

// What the launcher talks to, baked in at build time: `.env` for a local development launcher
// (http://127.0.0.1), `.env.public` for the public one (https://soloshell.st, npm run dist:public).
//
// Plain http only to this computer: the sign-in, the tickets and
// every download go through this address. electron.vite.config.ts already refuses to build
// a public launcher without https; this is the same rule at run time. A URL that breaks it is
// replaced by one that cannot resolve, so the launcher just finds no server.

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

const isSafe = (url: string) => {
	try {
		const u = new URL(url);
		return (
			u.protocol === 'https:' ||
			(u.protocol === 'http:' && LOOPBACK.test(u.hostname))
		);
	} catch {
		return false;
	}
};

const raw = import.meta.env.MAIN_VITE_SERVER_URL ?? '';

/** The launcher API on the website backend, without a trailing slash. */
export const SERVER = isSafe(raw)
	? raw.replace(/\/+$/, '')
	: 'https://server-address-refused.invalid/api/launcher';

if (SERVER !== raw.replace(/\/+$/, ''))
	Logger.error(
		`Server address ${raw || '(none)'} refused: plain http is allowed only to this computer`
	);

// The game's login server for Config.wtf (`SET realmList "..."`). It goes into a quoted line
// there, so only a host name or address with an optional port.
const realm = import.meta.env.MAIN_VITE_REALM_LIST ?? '127.0.0.1';

/** realmList and patchList in Config.wtf. */
export const REALM_LIST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(realm)
	? realm
	: '127.0.0.1';
