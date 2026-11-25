import crypto from 'node:crypto';
import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { ConfigWtfSchema, type PreferencesSchema } from '~common/schemas';
import { effectiveFarClip, farClipCap, horizonFarClip } from '~common/renderDistance';

import { fetchClientFile } from './clientFiles';
import { type ManifestEntry, fetchManifest } from './clientManifest';
import { isGameRunning } from './gameProcess';
import { type ExeEdit, macroSlotEdits, parkMacros, unparkMacros } from './macroSlots';
import Preferences from './preferences';

/*!
 * @license vanilla-tweaks (MIT), see below.
 *
 * The game settings that live in WoW.exe (the Game settings tab). Every write starts from the
 * unchanged exe of the download and sets each value absolutely, so switching a setting off
 * really brings back the original bytes.
 *
 * The file offsets of the large-address flag, render distance, field of view, frill distance,
 * nameplate range, camera distance, background sound and auto-loot, their values, and the bytes
 * of the camera-skip fix are taken from vanilla-tweaks:
 *
 *   vanilla-tweaks, https://github.com/brndd/vanilla-tweaks
 *   MIT License, Copyright (c) 2022 brndd
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 *   and associated documentation files (the "Software"), to deal in the Software without
 *   restriction, including without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 *   Software is furnished to do so, subject to the following conditions: The above copyright
 *   notice and this permission notice shall be included in all copies or substantial portions of
 *   the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 *   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 *   LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 *   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 *   DEALINGS IN THE SOFTWARE.
 *
 * The horizon limit, the macro slots (macroSlots.ts) and the original bytes for switching off are
 * our own reading of the exe.
 */

/** PE header "Characteristics"; bit 0x20 = IMAGE_FILE_LARGE_ADDRESS_AWARE (4 GB instead of 2). */
const PE_CHARACTERISTICS = 0x126;
const LARGE_ADDRESS_AWARE = 0x20;

/**
 * Upper end of the client's range check for the render distance. Its CVar handler refuses any
 * value outside 177 to this ("FarClip must be in range 177.0 - 777.0."), so the number written
 * here is what the game accepts at most - even from /console farclip. The same constant is the
 * limit of textureLodDist.
 */
const FAR_CLIP_LIMIT = 0x40fed8;

/**
 * Upper end of the horizon's range check (VA 0x810224; 2112 in the unchanged game). Its lower end
 * is the render distance + 528, so above 1584 nothing passes, the horizon stays 0 and the far
 * landscape shows as stripes across the sky (renderDistance.ts).
 */
const HORIZON_LIMIT = 0x410224;

const FIELD_OF_VIEW = 0x4089b4; // radians
const FRILL_DISTANCE = 0x467958;
const NAMEPLATE_RANGE = 0x40c448;
const CAMERA_DISTANCE = 0x4089a4;

/** One byte: 0x27 lets the sound play on in the background, 0x14 is the game's own. */
const BACKGROUND_SOUND = { at: 0x3a4869, on: 0x27, off: 0x14 };

/** Two conditional jumps: JNZ (0x75) loots without the modifier key, JZ (0x74) is the game's. */
const AUTO_LOOT = { at: [0x0c1ecf, 0x0c2b25], on: 0x75, off: 0x74 };

/** The camera-skip fix: code in five places. Its original bytes are not known here. */
const CAMERA_SKIP_FIX: ExeEdit[] = (
	[
		[
			0x02ccd0,
			'55 8b 05 48 4e 88 00 8b 0d 44 4e 88 00 e9 33 90 32 00 83 c0 32 83 c1 32 3b 0d a8 eb c4 00 7e 03 83 e9 01 3b 05 ac eb c4 00 7e 03 83 e8 01 83 e9 32 83 e8 32 89 05 48 4e 88 00 89 0d 44 4e 88 00 5d eb 0d'
		],
		[0x02d326, 'e9 b1 8a 32 00'],
		[0x02d334, '8b 35 48 4e 88 00'],
		[0x355d15, '83 f8 32 7d 03 83 c0 01 83 f9 32 7d 03 83 c1 01 e9 b8 6f cd ff'],
		[
			0x355ddc,
			'8d 4d f0 51 ff 35 00 4e 88 00 ff 15 50 f6 7f 00 8b 45 f0 8b 15 44 4e 88 00 e9 35 75 cd ff'
		]
	] as const
).map(([at, hex]): ExeEdit => [at, hex.split(' ').map(b => parseInt(b, 16))]);

/** What became of the game settings in WoW.exe; the Game settings tab shows it. */
export type ExePatchResult = 'patched' | 'gameRunning' | 'failed' | 'noClient';

/**
 * What the game starts with besides the settings, as Packs.farClipState() reads it: the HD pack
 * (`hd`), its Ultra textures (`ultra`), DXVK next to WoW.exe (`dxvk`). They decide how far the
 * render distance may go. This module must not ask Packs itself: Packs imports it.
 */
export type GameState = { hd?: boolean; ultra?: boolean; dxvk?: boolean };

type Config = PreferencesSchema['config'];

/** The tab's values with every gap filled by its default. */
export const settingsOf = (config?: Partial<Config>): Config => ConfigWtfSchema.parse(config ?? {});

/**
 * The render distance the game gets: the player's value inside what the current state
 * survives (renderDistance.ts). The same number goes into WoW.exe and Config.wtf.
 */
export const gameFarClip = (config: Config, state?: GameState) =>
	effectiveFarClip(
		config.farClip,
		farClipCap({
			hd: !!state?.hd,
			ultra: !!state?.ultra,
			dxvk: !!state?.dxvk,
			largeAddress: config.largeAddress !== false
		})
	);

/**
 * The unchanged WoW.exe: the copy on the update server when it is the one the signed client
 * manifest names (clientManifest.ts), or - without that - a backup made once beside the game's own
 * exe the first time it was needed.
 */
const pristineExe = async (exe: string) => {
	try {
		const got = await fetchManifest();
		if (!got.ok)
			throw Error(
				got.unsigned ? `its file list is refused: ${got.unsigned}` : 'the update server is not responding'
			);
		const listed = got.manifest.root.files.find(
			(f): f is Extract<ManifestEntry, { type: 'file' }> =>
				f.type === 'file' && f.name.toLowerCase() === 'wow.exe'
		);
		if (!listed) throw Error('the signed file list names no WoW.exe');
		const bytes = Buffer.from(await fetchClientFile(['WoW.exe']));
		const sha1 = crypto.createHash('sha1').update(bytes).digest('hex').toUpperCase();
		if (sha1 !== listed.hash.toUpperCase())
			throw Error(`the server's WoW.exe (SHA-1 ${sha1}) is not the one its signed file list names`);
		return bytes;
	} catch (e) {
		Logger.warn('No WoW.exe from the update server, the local backup is used', e);
	}
	const backup = `${exe}.orig`;
	if (!(await fs.pathExists(backup))) {
		Logger.log(`Keeping the current WoW.exe as ${backup}`);
		await fs.copy(exe, backup);
	}
	return fs.readFile(backup);
};

const writeEdits = (exe: Buffer, edits: readonly ExeEdit[]) => {
	for (const [at, bytes] of edits) exe.set(bytes, at);
};

/** Puts every setting of the tab into the buffer of the unchanged exe. */
const applySettings = (
	exe: Buffer,
	config: Config,
	farClip: number,
	macroSlots: ReturnType<typeof macroSlotEdits>
) => {
	const flags = exe.readUInt16LE(PE_CHARACTERISTICS);
	exe.writeUInt16LE(
		config.largeAddress !== false ? flags | LARGE_ADDRESS_AWARE : flags & ~LARGE_ADDRESS_AWARE,
		PE_CHARACTERISTICS
	);
	exe.writeFloatLE(farClip, FAR_CLIP_LIMIT);
	exe.writeFloatLE(horizonFarClip(farClip), HORIZON_LIMIT);
	exe.writeFloatLE(((config.fieldOfView ?? 90) * Math.PI) / 180, FIELD_OF_VIEW);
	exe.writeFloatLE(config.frillDistance, FRILL_DISTANCE);
	exe.writeFloatLE(config.nameplateRange, NAMEPLATE_RANGE);
	exe.writeFloatLE(config.cameraDistance, CAMERA_DISTANCE);
	exe.writeUInt8(
		config.soundInBackground ? BACKGROUND_SOUND.on : BACKGROUND_SOUND.off,
		BACKGROUND_SOUND.at
	);
	for (const at of AUTO_LOOT.at)
		exe.writeUInt8(config.alwaysAutoLoot ? AUTO_LOOT.on : AUTO_LOOT.off, at);
	if (macroSlots) writeEdits(exe, config.characterMacros ? macroSlots.on : macroSlots.off);
	if (config.cameraSkipFix) writeEdits(exe, CAMERA_SKIP_FIX);
	Logger.log(
		`WoW.exe settings: ${JSON.stringify({ ...config, farClip, horizon: horizonFarClip(farClip) })}`
	);
};

export const patchExecutable = async (state?: GameState): Promise<ExePatchResult> => {
	const { clientDir } = Preferences.data;
	if (!clientDir) return 'noClient';
	const config = settingsOf(Preferences.data.config);
	const exePath = path.join(clientDir, 'WoW.exe');
	const farClip = gameFarClip(config, state);
	if (farClip !== config.farClip)
		Logger.log(
			`The render distance ${config.farClip} is held at ${farClip} (HD pack ${
				state?.hd ? (state.ultra ? 'on, Ultra textures' : 'on') : 'off'
			}, DXVK ${state?.dxvk ? 'on' : 'off'}, Large Address Aware ${
				config.largeAddress !== false ? 'on' : 'off'
			})`
		);

	// Windows locks the image of a running exe: the write would only fail
	if (await isGameRunning(exePath)) {
		Logger.warn('WoW is running, WoW.exe keeps its settings for now');
		return 'gameRunning';
	}

	try {
		const exe = await pristineExe(exePath);
		// "More character macros" fits only the build its edits were made for
		const macroSlots = macroSlotEdits(exe);
		if (config.characterMacros && !macroSlots)
			Logger.warn(
				'"More character macros" (characterMacros) does not fit this WoW.exe, it stays at 18'
			);
		const moreMacros = !!config.characterMacros && !!macroSlots;

		// Off: the unchanged game reads 18 macros of a character and writes only those back, so
		// the others are set aside before the exe changes and return when the switch is on again
		// (switching back must not cost a macro). If that fails, the exe stays.
		if (!moreMacros)
			try {
				for (const line of parkMacros(clientDir))
					Logger.log(`More character macros is off - ${line}`);
			} catch (e) {
				Logger.error('Could not set the extra macros aside, WoW.exe stays as it is', e);
				return 'failed';
			}

		applySettings(exe, config, farClip, macroSlots);
		await fs.writeFile(exePath, exe);
		Logger.log('WoW.exe written with the game settings');

		if (moreMacros)
			try {
				for (const line of unparkMacros(clientDir))
					Logger.log(`More character macros is on - ${line}`);
			} catch (e) {
				Logger.error('Could not bring the parked macros back, they stay parked', e);
			}
		return 'patched';
	} catch (e) {
		Logger.error('Could not write the game settings into WoW.exe', e);
		return 'failed';
	}
};

/**
 * Play calls this right before the start, and the Mods tab after a switch changed the game
 * folder: the render-distance limit in WoW.exe follows the HD pack, its textures, DXVK and the
 * settings. Being the upper end of the game's own check, a higher Config.wtf value would be
 * thrown away by the game, a lower one would leave the console free to go past what the pack
 * survives. The horizon's limit belongs to it. The exe is written again only when one of the two
 * differs; true = it was.
 */
export const alignFarClipLimit = async (state?: GameState): Promise<boolean> => {
	const { clientDir } = Preferences.data;
	if (!clientDir) return false;
	const want = gameFarClip(settingsOf(Preferences.data.config), state);
	const wantHorizon = horizonFarClip(want);
	let have: number;
	let haveHorizon: number;
	try {
		const head = Buffer.alloc(4);
		const handle = await fs.open(path.join(clientDir, 'WoW.exe'), 'r');
		const floatAt = async (at: number) => {
			const { bytesRead } = await fs.read(handle, head, 0, 4, at);
			return bytesRead === 4 ? head.readFloatLE(0) : NaN;
		};
		try {
			have = await floatAt(FAR_CLIP_LIMIT);
			haveHorizon = await floatAt(HORIZON_LIMIT);
		} finally {
			await fs.close(handle);
		}
	} catch (e) {
		Logger.warn('Could not read the render-distance limit of WoW.exe', e);
		return false;
	}
	if (Number.isNaN(have) || Number.isNaN(haveHorizon)) return false;
	if (Math.abs(have - want) < 0.5 && Math.abs(haveHorizon - wantHorizon) < 0.5) return false;
	Logger.log(
		`WoW.exe limits the render distance to ${have} (horizon ${haveHorizon}), the game is to get ${want} (horizon ${wantHorizon})`
	);
	return (await patchExecutable(state)) === 'patched';
};
