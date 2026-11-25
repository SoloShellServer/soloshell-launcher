import path from 'node:path';

import { screen } from 'electron';
import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { horizonFarClip } from '~common/renderDistance';
import { REALM_LIST } from '~main/server';

import { type GameState, gameFarClip, settingsOf } from './exePatches';
import Preferences from './preferences';

/**
 * The login server and the realm. realmd listens on its standard port 3724, so the host is
 * enough. realmName must be exactly realmlist.name in the realmd database, or the client does not
 * preselect the realm. There is one realm (the Live/PTR choice went in 1.3.0).
 */
const LOGIN = { realmList: REALM_LIST, patchList: REALM_LIST, realmName: 'SoloShell' } as const;

type Value = string | number;

/** `SET name "value"` lines; a line without a value is dropped. */
const readCvars = (text: string) => {
	const cvars = new Map<string, string>();
	for (const line of text.split(/\r?\n/)) {
		const m = /^\s*SET\s+(\w+)\s+"(.+)"\s*$/.exec(line);
		if (m) cvars.set(m[1], m[2]);
	}
	return cvars;
};

/**
 * Start values of a fresh install, written as Config.wtf holds them. Whatever the game wrote into
 * the file since (its own Options window on the login screen, character select and in the game
 * menu) wins over these.
 */
const FRESH_INSTALL = `
	SET gxRefresh "60"
	SET gxWindow "1"
	SET gxMaximize "1"
	SET gxTripleBuffer "1"
	SET gxMultisample "8"
	SET gxMultisampleQuality "0"
	SET anisotropic "16"
	SET trilinear "1"
	SET specular "1"
	SET pixelShaders "1"
	SET M2UsePixelShaders "1"
	SET fullAlpha "1"
	SET shadowLevel "0"
	SET frillDensity "48"
	SET SmallCull "0.01"
	SET DistCull "888.8"
	SET particleDensity "1"
	SET unitDrawDist "300"
	SET weatherDensity "3"
	SET movieSubtitle "1"
	SET minimapZoom "0"
	SET minimapInsideZoom "0"
	SET SoundZoneMusicNoDelay "1"
	SET scriptMemory "512000"
`;

/** The start values, with the resolution and colour depth of the screen the launcher runs on. */
const freshInstall = () => {
	const display = screen.getPrimaryDisplay();
	const cvars = new Map<string, Value>([
		['gxResolution', `${display.bounds.width}x${display.bounds.height}`],
		['gxColorBits', display.colorDepth],
		['gxDepthBits', display.colorDepth]
	]);
	for (const [name, value] of readCvars(FRESH_INSTALL)) cvars.set(name, value);
	return cvars;
};

/**
 * Writes WTF\Config.wtf right before the game starts. Kept from the file: everything the game
 * saved there. Always written: the login server and realm, the render distance and its horizon
 * (held inside what the Mods tab's state survives), the camera distance, and a few switches the
 * launcher's features rely on.
 *
 * `account` comes from the launcher sign-in on Play: the login screen of our client (patch-S.mpq,
 * AccountLogin.lua) reads accountName as "NAME TICKET", puts the name back and logs in with the
 * ticket. Without a ticket only the name stays, and a ticket left from a start that never reached
 * the login screen is dropped.
 */
export const patchConfig = async (
	account?: { name: string; ticket?: string },
	state?: GameState
) => {
	const { clientDir } = Preferences.data;
	if (!clientDir) return;
	const config = settingsOf(Preferences.data.config);
	const file = path.join(clientDir, 'WTF', 'Config.wtf');
	// a fresh client has neither WTF nor Config.wtf
	const saved = readCvars(
		(await fs.pathExists(file)) ? await fs.readFile(file, 'utf8') : ''
	);
	const farClip = gameFarClip(config, state);
	const savedName = saved.get('accountName')?.split(' ')[0];

	const cvars = new Map<string, Value | undefined>(freshInstall());
	for (const [name, value] of saved) cvars.set(name, value);
	const fixed: Record<string, Value | undefined> = {
		accountName: account
			? account.ticket
				? `${account.name} ${account.ticket}`
				: account.name
			: savedName,
		CameraDistanceMax: config.cameraDistance,
		farClip,
		// spelled as the game spells the CVar, so its own line is replaced and not doubled; the
		// game refuses a horizon that does not fit the render distance and draws stripes instead
		horizonfarclip: horizonFarClip(farClip),
		...LOGIN,
		// no hardware detection: it would throw the settings above away after a driver update
		hwDetect: 0,
		// Game settings "Always start in a maximized window": the way back from a display mode
		// that shows nothing (fullscreen can stay black)
		...(config.forceWindowed ? { gxWindow: 1, gxMaximize: 1 } : {}),
		gxCursor: 1,
		M2UseShaders: 1,
		// addons whose Interface number is older still load
		checkAddonVersion: 0
	};
	for (const [name, value] of Object.entries(fixed)) cvars.set(name, value);

	const lines = [...cvars]
		.filter((entry): entry is [string, Value] => entry[1] !== undefined && entry[1] !== null)
		.map(([name, value]) => `SET ${name} "${value}"`);
	await fs.ensureDir(path.dirname(file));
	// removed first: a read-only Config.wtf would refuse the write, the delete clears that
	await fs.remove(file);
	await fs.writeFile(file, lines.join('\n'));
	Logger.log('Config.wtf written for launch');
};
