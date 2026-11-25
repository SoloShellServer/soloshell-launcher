import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin, loadEnv } from 'electron-vite';
import type { Plugin } from 'vite';

/** The import aliases, as tsconfig.paths.json declares them for TypeScript. */
const aliases = {
	'~build': resolve('build'),
	'~common': resolve('src/common'),
	'~main': resolve('src/main'),
	'~renderer': resolve('src/renderer')
};

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/**
 * A launcher for players (--mode public, .env.public) is never built against plain http or this
 * computer: the sign-in would travel unencrypted, or the players' launchers would look for the
 * server on their own machines. src/main/server.ts makes the same check at
 * run time.
 */
const refuseUnsafePublicBuild = (mode: string) => {
	if (mode !== 'public') return;
	const env = loadEnv(mode, process.cwd(), 'MAIN_VITE_');
	const server = env.MAIN_VITE_SERVER_URL ?? '';
	const realm = env.MAIN_VITE_REALM_LIST ?? '';
	let host: string;
	let protocol: string;
	try {
		({ hostname: host, protocol } = new URL(server));
	} catch {
		throw new Error(`public build: MAIN_VITE_SERVER_URL "${server}" is not a URL`);
	}
	if (protocol !== 'https:' || LOOPBACK.test(host))
		throw new Error(`public build: MAIN_VITE_SERVER_URL must be https to a public host, not "${server}"`);
	if (!realm || LOOPBACK.test(realm.replace(/:\d+$/, '')))
		throw new Error(`public build: MAIN_VITE_REALM_LIST must be the public login server, not "${realm}"`);
};

/**
 * The window's Content Security Policy, written into index.html of a build (not the dev server,
 * whose module reload needs inline scripts and a socket): scripts, styles and fonts only from the
 * launcher itself; pictures also from the web (news, addon previews); no requests of the page's own
 * (it reaches the main process only through tRPC), no frames, no plugins, no forms.
 */
const CSP = [
	"default-src 'self'",
	"script-src 'self'",
	// React sets style attributes
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: https:",
	"font-src 'self' data:",
	"connect-src 'none'",
	"object-src 'none'",
	"frame-src 'none'",
	"base-uri 'none'",
	"form-action 'none'"
].join('; ');

const contentSecurityPolicy = (): Plugin => ({
	name: 'soloshell-csp',
	apply: 'build',
	transformIndexHtml: html =>
		html.replace(
			/<meta charset="utf-8" \/>/,
			`<meta charset="utf-8" />\n\t\t<meta http-equiv="Content-Security-Policy" content="${CSP}" />`
		)
});

export default defineConfig(({ mode }) => {
	refuseUnsafePublicBuild(mode);
	// the main process loads its packages from node_modules at run time; the preload script gets
	// electron-trpc bundled in, because the window is sandboxed (index.ts) and a sandboxed preload may
	// require nothing but electron; the window gets everything bundled
	return {
		main: { resolve: { alias: aliases }, plugins: [externalizeDepsPlugin()] },
		preload: { plugins: [externalizeDepsPlugin({ exclude: ['electron-trpc'] })] },
		renderer: { resolve: { alias: aliases }, plugins: [react(), contentSecurityPolicy()] }
	};
});
