/**
 * Render distance (CVar farClip), the Game settings slider: how far it may go.
 *
 * The client is a 32-bit program. What it loads within the render distance grows with the square
 * of it, and when the address space is full the game ends with "not enough memory resources"
 * (File WCHUNK, in the loading screen or minutes into a city). Measured on 2026-10-07 in
 * Stormwind at 2560x1440 with 8x multisampling, a full set of addons and a round through the city:
 * 1250 with the HD pack peaks at 2.94 GB, 2500 without it at 2.63 GB,
 * and without Large Address Aware (2 GB) the game holds at 777. The slider went to 10000 before.
 *
 * Measured again on 2026-10-08 with 20 hired companions in tier 3 around the character,
 * which is what the two limits for the HD pack's variants rest on: its Ultra textures cost
 * next to nothing alone and 0.15 GB more than the standard ones with the companions (1250 peaks
 * at 3.24 GB, 1000 at 3.05), and DXVK saves the pack over 1 GB (2000 peaks at 2.77 GB, 2.88 with
 * Ultra). Without the pack DXVK saves almost nothing, so it does not move that limit.
 *
 * `config.farClip` in the settings is the PLAYER'S value and is never overwritten by a limit:
 * what the game gets is effectiveFarClip(). So a value above the HD limit comes back by itself
 * when the pack is switched off again.
 */
export const FAR_CLIP = {
	min: 100,
	step: 50,
	/** the game's own limit, and the default */
	vanilla: 777,
	/** without the HD pack; also the highest value the settings keep */
	max: 2500,
	/** while the HD pack is on */
	maxHd: 1250,
	/** the HD pack with its Ultra textures */
	maxHdUltra: 1000,
	/** the HD pack while DXVK is next to WoW.exe, standard or Ultra textures */
	maxHdDxvk: 2000,
	/** Large Address Aware off */
	maxNoLargeAddress: 777
} as const;

/** The id of the HD graphics pack in the server's list (website/server/launcher/packs.ts). */
export const HD_PACK_ID = 'hd';

/** The pack's part with the character and gear textures, and its 4x option (same list). */
export const HD_TEXTURES = { module: 'textures', ultra: 'ultra' } as const;

/** The id of the DXVK mod (packsCore.ts, DXVK.id). */
export const DXVK_MOD_ID = 'dxvk';

/**
 * The HD pack counts as on when the player chose it or it is in the game folder: the next start
 * of the game loads it either way (a choice made while the game runs is applied by Play).
 */
export const isHdPackOn = (pack?: { wish?: boolean; state: string }) =>
	!!pack && (pack.wish === true || pack.state === 'on');

/**
 * The pack is on with its Ultra textures. They LOWER the limit, so either sign is enough, as with
 * the pack's own switch: Ultra is picked (and no part it needs is off - `value` is the pick
 * alone, `blockedBy` names what is missing for it), or a file of it is in Data although something
 * else is picked (the launcher leaves a loadable set there when the picked one is not fetched
 * yet). A pick that is still stored while the pack is off counts for nothing.
 */
export const isUltraOn = (pack?: {
	wish?: boolean;
	state: string;
	modules?: {
		id: string;
		value: string;
		blockedBy?: string[];
		values?: { id: string; active?: boolean }[];
	}[];
}) => {
	const textures = pack?.modules?.find(m => m.id === HD_TEXTURES.module);
	return (
		isHdPackOn(pack) &&
		!!textures &&
		((textures.value === HD_TEXTURES.ultra && !textures.blockedBy?.length) ||
			!!textures.values?.some(v => v.id === HD_TEXTURES.ultra && v.active))
	);
};

/**
 * DXVK counts only while one of its two files really is next to WoW.exe (state 'on': size and
 * checksum are ours) and the player has not switched it off. It RAISES the limit, so the choice
 * alone, a download still running or some other d3d9.dll must not count - the other way round
 * from the pack and its textures. Switched off while the game runs, the file is still there
 * until the next Play takes it away: that already counts as off.
 */
export const isDxvkOn = (mod?: { state: string; wish?: boolean }) =>
	mod?.state === 'on' && mod.wish !== false;

/** What decides how far the render distance may go. */
export type FarClipState = {
	hd: boolean;
	/** the pack's Ultra textures; means something only with `hd` */
	ultra?: boolean;
	/** DXVK is next to WoW.exe; moves the limit only with `hd` */
	dxvk?: boolean;
	largeAddress: boolean;
};

/** The highest render distance the game survives in this state. */
export const farClipCap = (state: FarClipState) =>
	!state.largeAddress
		? FAR_CLIP.maxNoLargeAddress
		: !state.hd
		? FAR_CLIP.max
		: state.dxvk
		? FAR_CLIP.maxHdDxvk
		: state.ultra
		? FAR_CLIP.maxHdUltra
		: FAR_CLIP.maxHd;

const within = (v: number, min: number, max: number) =>
	Math.min(max, Math.max(min, v));

/** What the game gets: the player's value, held inside the current limit. */
export const effectiveFarClip = (wish: number | null | undefined, cap: number) =>
	within(
		typeof wish === 'number' && !isNaN(wish) ? wish : FAR_CLIP.vanilla,
		FAR_CLIP.min,
		cap
	);

/** What the settings keep: a value from before the limits comes down into the range. */
export const storedFarClip = (v: number) => within(v, FAR_CLIP.min, FAR_CLIP.max);

/**
 * The horizon (CVar horizonfarclip). Behind the detailed world the client draws the continent's
 * coarse height map (the .wdl file) in the fog colour, from the render distance minus 33 out to
 * this value. Its own check (WoW.exe, VA 0x689250) takes a value only from render distance + 528
 * up to 2112, so above a render distance of 1584 it refuses its own default "2112" and the value
 * stays 0. With "near 1967, far 0" the projection of that pass is never built and an identity
 * matrix is left in its place: the coarse mesh is then drawn only where it runs through a box
 * of two yards around the camera, in front of the sky - a fog-coloured to white stripe with two
 * parallel edges that comes and goes with every step (reported on 2026-10-09 with render
 * distance 2000; nothing to do with the HD sky, which only made it easy to see).
 *
 * So the horizon follows the render distance: the game's default while that is valid, else the
 * least the check allows. The same number goes into Config.wtf and, as the upper end of the
 * check, into WoW.exe (patcher.ts).
 */
export const HORIZON = {
	/** the game's default and, unpatched, the upper end of its check */
	vanilla: 2112,
	/** the minimum the check wants past the render distance: one map tile */
	beyond: 528
} as const;

/** The horizon distance the game gets for this render distance. */
export const horizonFarClip = (farClip: number) =>
	Math.max(HORIZON.vanilla, Math.ceil(farClip) + HORIZON.beyond);
