// Which launcher API a built main bundle talks to: the string electron-vite baked in for
// MAIN_VITE_SERVER_URL. pack-public.mjs and publish-website.mjs use it so a local build never
// lands among the public downloads and the public one never replaces a local development one.
import path from 'node:path';

import asar from '@electron/asar';

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/** The first "http(s)://…/api/launcher" in the bundle, or null. */
export const bundleServer = (source) =>
	/(https?:\/\/[^"'`\s]+?\/api\/launcher)["'`]/.exec(source)?.[1] ?? null;

export const isPublicServer = (url) => {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && !LOOPBACK.test(u.hostname);
	} catch {
		return false;
	}
};

export const isLocalServer = (url) => {
	try {
		return LOOPBACK.test(new URL(url).hostname);
	} catch {
		return false;
	}
};

/** The server of a packed launcher: out/main/index.js inside resources/app.asar. */
export const packedServer = (appAsar) =>
	bundleServer(
		// asar paths use the platform's separator (backslashes on Windows)
		asar.extractFile(appAsar, path.join('out', 'main', 'index.js')).toString('utf8')
	);

/**
 * Entries of app.asar besides the app itself (out/, node_modules/, package.json). resources/gfx is
 * the app too: the graphics mod the launcher carries (as of 1.2.14; packs.ts reads it from
 * app.asar.unpacked). Anything else under resources/ is named like any other stray entry
 * (resources/comfy, Comfy Atmosphere, was carried by 1.2.19 and 1.2.20 only).
 */
export const strayEntries = (appAsar) => {
	const stray = new Set();
	for (const p of asar.listPackage(appAsar)) {
		const [top, second] = p.split(/[\\/]/).filter(Boolean);
		if (!top || ['out', 'node_modules', 'package.json'].includes(top)) continue;
		if (top === 'resources' && (second === undefined || second === 'gfx')) continue;
		stray.add(top === 'resources' ? `resources/${second}` : top);
	}
	return [...stray];
};
