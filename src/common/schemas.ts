import { z } from 'zod';

import { FAR_CLIP, storedFarClip } from './renderDistance';

/*
 * The launcher's settings as settings.json keeps them, and the shapes the window and the main
 * process hand each other. The keys are those of the file players already have: a renamed key
 * would lose what they saved.
 */

/**
 * A form field's value as a number: an emptied box sends '', a typed one a string. Empty,
 * missing and null take the fallback; text that is not a number fails the check.
 */
const numberField = (fallback: number) =>
	z.preprocess(
		raw =>
			raw === '' || raw === null || raw === undefined
				? fallback
				: typeof raw === 'string'
				? Number(raw)
				: raw,
		z.number()
	);

/** A switch; missing or null (an older settings.json) is the fallback. */
const switchField = (fallback = false) =>
	z
		.boolean()
		.nullish()
		.transform(on => on ?? fallback);

/** The Game settings tab: what goes into WoW.exe (modules/exePatches.ts) and Config.wtf. */
export const ConfigWtfSchema = z.object({
	largeAddress: switchField(true),
	nameplateRange: numberField(41),
	alwaysAutoLoot: switchField(),
	/** WoW.exe only (modules/macroSlots.ts): 108 macros per character instead of 18 */
	characterMacros: switchField(),
	fieldOfView: numberField(110),
	/**
	 * The player's own render distance. The game gets it held inside the limit of the moment
	 * (renderDistance.ts); a value saved above every limit by an old launcher comes down to the
	 * highest one as the settings load.
	 */
	farClip: z.preprocess(
		raw => {
			const n =
				raw === '' || raw === null || raw === undefined
					? FAR_CLIP.vanilla
					: typeof raw === 'string'
					? Number(raw)
					: raw;
			return typeof n === 'number' && !Number.isNaN(n) ? storedFarClip(n) : n;
		},
		z.number()
	),
	frillDistance: numberField(70),
	cameraSkipFix: switchField(true),
	cameraDistance: numberField(50),
	soundInBackground: switchField(true),
	/** Config.wtf only: the maximized window at every start, whatever the game's options say */
	forceWindowed: switchField()
});
export type ConfigWtfSchema = z.infer<typeof ConfigWtfSchema>;

const text = z.string();
const maybeText = text.optional();
const pixels = z.number();

/** where the window was and how large it was, for "remember the window's place and size" */
const WindowBox = z.object({ x: pixels, y: pixels, width: pixels, height: pixels });

export const PreferencesSchema = z.object({
	/** set at every start, never stored: the launcher runs as SoloLauncher.exe in the game folder */
	isPortable: z.boolean().optional(),
	// "server" (Live/PTR) has been gone since 1.3.0: there is only the live realm. An old settings.json
	// still has the key; parsing drops it, and the next save leaves it out.
	clientDir: maybeText,
	/** what the client calls itself (modules/clientVersion.ts) */
	version: maybeText,
	reopenLauncher: switchField(),
	cleanWdb: switchField(),
	rememberPosition: switchField(),
	windowPosition: WindowBox.nullish(),
	/** Mods tab: on or off per pack id; no entry = never switched */
	packs: z.record(z.boolean()).default({}),
	/** Mods tab: per pack and part 'off', 'on' or an option id; no entry = the list's default */
	packModules: z.record(z.record(z.string())).default({}),
	/** Mods tab: the picked version of a mod that comes in several (DXVK) */
	modVersions: z.record(z.string()).default({}),
	config: ConfigWtfSchema.default({})
});
export type PreferencesSchema = z.infer<typeof PreferencesSchema>;

/**
 * The `## Key: value` lines of an addon's .toc that the Addons tab shows, under the names WoW
 * gives them.
 */
export const TocDataSchema = z.object({
	Title: text,
	Notes: text,
	Author: text,
	Version: text,
	Interface: text,
	Dependencies: maybeText,
	OptionalDeps: maybeText
});
export type TocData = z.infer<typeof TocDataSchema>;

/** Where an addon stands, from the Addons tab's point of view. */
const ADDON_STATES = [
	'available',
	'fetching',
	'unknown',
	'upToDate',
	'outOfDate',
	/**
	 * a newer version is out, but our patch for the addon does not fit it yet: the addon stays as
	 * it is (with our changes) until the catalog's patch fits (addons.ts, #heldBack)
	 */
	'heldBack',
	/** a git repository with something of its own: shown, never updated */
	'modified',
	/** comes with the client download; the game update keeps it current */
	'bundled',
	'downloading',
	'invalid'
] as const;

/** One addon as the main process and the window hand it to each other. */
export const AddonDataSchema = z.object({
	folder: text,
	status: z.enum(ADDON_STATES),
	toc: TocDataSchema.optional(),
	/** a git addon's repository and branch */
	git: maybeText,
	branch: maybeText,
	/** what went wrong, a clone's progress, the picture of its repository page */
	error: maybeText,
	progress: maybeText,
	preview: maybeText,
	/** 'server': from the classic collection our backend mirrors, installed over HTTP */
	source: z.enum(['git', 'server']).optional(),
	/** collection addons: content hash, size in bytes, file count, page of the source */
	hash: maybeText,
	size: z.number().optional(),
	files: z.number().optional(),
	sourceUrl: maybeText
});
export type AddonData = z.infer<typeof AddonDataSchema>;
