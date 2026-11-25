import path from 'node:path';
import { statfs } from 'node:fs/promises';

import { app } from 'electron';
import fetch from 'node-fetch';
import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { SERVER } from '~main/server';
import {
	DXVK_MOD_ID,
	HD_PACK_ID,
	HD_TEXTURES,
	isDxvkOn,
	isHdPackOn,
	isUltraOn
} from '~common/renderDistance';

import Preferences from './preferences';
import { signedPackDefs } from './packList';
import { UnsignedError, checkSignature } from './signature';
import StatusFeed from './statusFeed';
import { isGameRunning } from './gameProcess';
import { patchConfig } from './configWtf';
import { alignFarClipLimit, patchExecutable } from './exePatches';
import {
	type GfxBundle,
	GFX,
	disableGfx,
	enableGfx,
	fetchGfxBundle,
	guardGfx,
	inspectGfx,
	keepGfxSettings,
	newerGfx,
	parseGfxOffer,
	storedGfxBundle,
	versionAtLeast,
	readGfxBundle
} from './gfxCore';
import {
	type HashCache,
	type PackChoice,
	type PackDef,
	type PackErrorCode,
	type PackState,
	DXVK,
	DXVK_VERSIONS,
	PackError,
	createSpeedMeter,
	disableMod,
	disablePack,
	dxvkVersion,
	enableMod,
	enablePack,
	fetchMod,
	fetchPack,
	guardMod,
	guardPack,
	httpGet,
	inspectMod,
	inspectPack,
	parsePackList,
	removePack,
	resolveChoice,
	vulkanLoaderPresent
} from './packsCore';

/**
 * The optional packs of the Mods tab: the HD graphics pack goes into the
 * player's one client folder and out again. The work itself is in packsCore.ts; this module
 * knows the settings, the server's list and the window.
 *
 * The player's choice is `packs[id]` in the settings (on or off) and `packModules[id]` (which
 * parts of it); what is really installed is read from the folder every time (the disk is the
 * truth). The choice is applied at once when the game is closed, otherwise by beforeLaunch() at
 * the next Play.
 */

/** A part of a pack the player can switch. */
export type PackModuleStatus = {
	id: string;
	title: string;
	notes: string;
	/** true: a checkbox. false: one of `values` or none. */
	simple: boolean;
	/**
	 * what it can be set to besides 'off' ('on' alone for a simple part), with size and presence.
	 * `here`: its files are in Data or checked in the store. `active`: one of them is in Data, the
	 * game loads it - even when something else is picked (the render distance asks, renderDistance.ts)
	 */
	values: {
		id: string;
		title: string;
		notes: string;
		size: number;
		here: boolean;
		active: boolean;
	}[];
	/** what the player picked: 'off', 'on' or an option's id; the list's default if never */
	value: string;
	/** titles of required parts that are off: this part is off whatever is picked */
	blockedBy: string[];
};

export type PackStatus = {
	id: string;
	title: string;
	notes: string;
	credit: { name: string; url: string };
	/** bytes of the whole pack, and how many of them are in the folder */
	size: number;
	have: number;
	/**
	 * absent: nothing there. incomplete: some of what is chosen is missing (a paused
	 * download, a missing or damaged file). ready: what is chosen is there, off. on: the game
	 * loads it. With `have` below `size` in ready or on, parts that are not chosen are still to
	 * be fetched.
	 */
	state: 'absent' | 'incomplete' | 'ready' | 'on';
	/** on, but Data does not hold the chosen parts yet: the next Play switches them */
	changing?: boolean;
	/** no part is chosen: there is nothing to switch on */
	empty?: boolean;
	/** the parts the player can switch; none for a pack in one piece */
	modules: PackModuleStatus[];
	/** what the player chose; undefined = never used the switch */
	wish?: boolean;
	/** a download or a checksum run is going on, and on which file */
	busy?: 'download' | 'verify';
	current?: string;
	/** bytes per second of the running download, once a second of it has been measured */
	speed?: number;
	/** the choice takes effect with the next Play (the game was running) */
	pending?: boolean;
	/** still in the server's list; a pack that is not can be switched and removed, not fetched */
	offered: boolean;
	error?: { code: PackErrorCode | 'failed' | 'gameRunning'; message: string };
};

/**
 * A mod that is one DLL next to WoW.exe (currently: DXVK). What it is and what it needs is told by the
 * window itself (ModsTab.tsx); only what is on the disk comes from here.
 */
export type ModStatus = {
	id: 'dxvk';
	/** the version the player picked (the default if none), and all there are to pick from */
	version: string;
	versions: string[];
	/** the version next to WoW.exe right now; not the picked one until the next Play has applied it */
	activeVersion?: string;
	/**
	 * absent: the picked version is not fetched and none is on. ready: fetched, off.
	 * on: one of our versions is next to WoW.exe, the game uses it.
	 */
	state: 'absent' | 'ready' | 'on';
	/** another d3d9.dll (not ours) is next to WoW.exe; switching on moves it aside */
	foreign: boolean;
	wish?: boolean;
	/** bytes of the release archive, and how many are here while it is being fetched */
	size: number;
	have: number;
	busy?: 'download';
	speed?: number;
	pending?: boolean;
	offered: boolean;
	/** Windows has a Vulkan loader; without one DXVK cannot work */
	vulkan: boolean;
	error?: PackStatus['error'];
};

/**
 * The graphics mod (gfxCore.ts): our own Direct3D 9 proxy, which the launcher carries. Present
 * only in a launcher that was built with it.
 */
export type GfxStatus = {
	id: 'gfx';
	/** the version this launcher has: the one it carries, or a newer one it fetched from its server */
	version: string;
	/**
	 * the server has a newer version: fetching = it is being downloaded, failed = that did not work
	 * (tried again later), launcher = it needs a newer launcher than this one
	 */
	update?: { version: string; state: 'fetching' | 'failed' | 'launcher' };
	/** absent: its files are not in the game folder. ready: there, off. on: the game loads it. */
	state: 'absent' | 'ready' | 'on';
	/** a build other than this launcher's is in the game folder (placed by hand); it stays in use */
	foreign: boolean;
	/** an older version a launcher placed is there; the switch or the next Play brings this one */
	outdated: boolean;
	wish?: boolean;
	/** the choice takes effect with the next Play (the game was running) */
	pending?: boolean;
	/** DXVK is next to WoW.exe; most of the effects need it on most graphics cards */
	dxvk: boolean;
	/** the game folder has the loader that reads dlls.txt; without it the mod cannot be loaded */
	loader: boolean;
	error?: PackStatus['error'];
};

export type PacksStatus = {
	loaded: boolean;
	packs: PackStatus[];
	mods: ModStatus[];
	gfx?: GfxStatus;
};

const LIST_TIMEOUT_MS = 5000;
/** while the launcher stays open it asks its server this often for a newer version of the graphics mod */
const GFX_CHECK_MS = 30 * 60 * 1000;

class PacksClass extends StatusFeed<PacksStatus> {
	constructor() {
		super({ loaded: false, packs: [], mods: [] });
	}

	#defs: PackDef[] = [];
	#offered = new Set<string>();
	#cache: HashCache = {};
	#errors = new Map<string, PackStatus['error']>();
	#job?: {
		id: string;
		stop: AbortController;
		busy: PackStatus['busy'];
		current?: string;
		/** bytes of the pack that are there, as the download last reported */
		done: number;
		meter: ReturnType<typeof createSpeedMeter>;
	};
	/** the DLL mods the server lets the launcher offer */
	#mods = new Set<string>();
	/** the graphics mod's files in this launcher; null = looked, there are none */
	#gfxBundle?: GfxBundle | null;
	/** a newer version of it, fetched from the server (now or during an earlier start) */
	#gfxFetched?: GfxBundle;
	#gfxUpdate?: GfxStatus['update'];
	#gfxChecking = false;
	#modJob?: { stop: AbortController; have: number; meter: ReturnType<typeof createSpeedMeter> };
	/** one switch at a time: two renames of the same files must not cross */
	#queue: Promise<unknown> = Promise.resolve();

	get #listPath() {
		return path.join(Preferences.userDataDir, 'packs-list.json');
	}
	get #cachePath() {
		return path.join(Preferences.userDataDir, 'packs-cache.json');
	}

	#serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(work, work);
		this.#queue = run.catch(() => undefined);
		return run;
	}

	#wish(id: string) {
		return Preferences.data.packs?.[id];
	}

	/** the DXVK version the player picked; the default if none */
	#modVersion() {
		return dxvkVersion(Preferences.data.modVersions?.[DXVK.id]);
	}

	get #gfxStore() {
		return path.join(Preferences.userDataDir, 'gfx');
	}

	/**
	 * The graphics mod as this launcher has it: the files it carries (resources/gfx; outside the
	 * archive in a packed launcher) or a newer version it fetched from its server before
	 * (<launcher data>\gfx\<version>), whichever is newer. The public launcher offers it only
	 * while its server names it, like DXVK; a local development build whenever it has the files.
	 */
	async #gfx() {
		if (this.#gfxBundle === undefined) {
			const dir = path.join(
				app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'),
				'resources',
				GFX.id
			);
			this.#gfxBundle = (await readGfxBundle(dir).catch(() => undefined)) ?? null;
			this.#gfxFetched = await storedGfxBundle(this.#gfxStore).catch(() => undefined);
			Logger.log(
				this.#gfxBundle
					? `Graphics mod: this launcher carries ${this.#gfxBundle.version} (${this.#gfxBundle.files.length} files)`
					: `Graphics mod: none in ${dir}`
			);
			if (this.#gfxFetched)
				Logger.log(
					`Graphics mod: ${this.#gfxFetched.version} was fetched from the server before (${this.#gfxFetched.dir})`
				);
		}
		const best = newerGfx(this.#gfxBundle ?? undefined, this.#gfxFetched);
		if (!best) return undefined;
		if (import.meta.env.MODE === 'public' && !this.#mods.has(GFX.id)) return undefined;
		return best;
	}

	/**
	 * Asks the server whether it has a newer version of the graphics mod than this launcher, and
	 * if so fetches it (a mod update must not need a new launcher). The
	 * files are checked against the checksums of the server's list; where the mod is switched on and
	 * the game is closed they go into the game folder at once, else the next Play brings them.
	 * Runs beside everything else: a server that does not respond changes nothing.
	 */
	async #checkGfx() {
		if (this.#gfxChecking) return;
		this.#gfxChecking = true;
		try {
			if (import.meta.env.MODE === 'public' && !this.#mods.has(GFX.id)) return;
			const r = await fetch(`${SERVER}/gfx.json`, { timeout: LIST_TIMEOUT_MS });
			// 404: a backend from before this, or one with no version published
			if (!r.ok) return;
			const body = await r.buffer();
			// the offer names a DLL the game loads: taken only with a valid signature (signature.ts)
			const sig = await fetch(`${SERVER}/gfx.json.sig`, { timeout: LIST_TIMEOUT_MS });
			try {
				if (!sig.ok) throw new UnsignedError(`the server sends no signature for it (HTTP ${sig.status})`);
				checkSignature(body, await sig.buffer());
			} catch (e) {
				Logger.warn(`Graphics mod: the server's offer is refused, ${e instanceof Error ? e.message : e}`);
				return;
			}
			const offer = parseGfxOffer(JSON.parse(body.toString('utf8')));
			if (!offer) {
				Logger.warn('Graphics mod: what the server offers is nothing this launcher takes');
				return;
			}
			const have = await this.#gfx();
			if (have && have.serial >= offer.serial) {
				this.#gfxUpdate = undefined;
				return;
			}
			if (offer.minLauncher && !versionAtLeast(app.getVersion(), offer.minLauncher)) {
				Logger.log(
					`Graphics mod: the server has ${offer.version}, which needs launcher ${offer.minLauncher} (this is ${app.getVersion()})`
				);
				this.#gfxUpdate = { version: offer.version, state: 'launcher' };
				return;
			}
			Logger.log(
				`Graphics mod: the server has ${offer.version} (this launcher has ${have?.version ?? 'none'}), fetching ${offer.files.length} files`
			);
			this.#gfxUpdate = { version: offer.version, state: 'fetching' };
			await this.publish();
			const bundle = await fetchGfxBundle(this.#gfxStore, offer, async name => {
				const f = await fetch(`${SERVER}/gfx/${offer.version}/${name}`, { timeout: 30000 });
				if (!f.ok) throw Error(`HTTP ${f.status} for ${name}`);
				return f.buffer();
			});
			this.#gfxFetched = bundle;
			this.#gfxUpdate = undefined;
			// what was fetched before is not needed any more
			await storedGfxBundle(this.#gfxStore).catch(() => undefined);
			Logger.log(`Graphics mod: ${bundle.version} fetched (${bundle.dir})`);
			const clientDir = Preferences.data.clientDir;
			if (
				clientDir &&
				this.#wish(GFX.id) === true &&
				(await fs.pathExists(path.join(clientDir, 'Data'))) &&
				!(await this.#gameRunning(clientDir))
			)
				await this.#serial(async () => {
					const did = await guardGfx(clientDir, true, bundle);
					did.forEach(d => Logger.log(`Graphics mod after the update: ${d}`));
				});
		} catch (e) {
			Logger.warn('Graphics mod: could not get the new version', e);
			if (this.#gfxUpdate?.state === 'fetching') this.#gfxUpdate = { ...this.#gfxUpdate, state: 'failed' };
		} finally {
			this.#gfxChecking = false;
			await this.publish().catch(() => undefined);
		}
	}

	#setWish(id: string, on: boolean) {
		Preferences.update({ packs: { ...Preferences.data.packs, [id]: on } });
	}

	/** the parts of this pack the player picked; what is not in it is the list's default */
	#choice(id: string): PackChoice {
		return Preferences.data.packModules?.[id] ?? {};
	}

	#modules(def: PackDef, choice: PackChoice, state?: PackState): PackModuleStatus[] {
		const picked = resolveChoice(def, choice, false);
		const resolved = state?.choice ?? resolveChoice(def, choice);
		return def.modules.map(m => {
			const of = (value: string) =>
				def.files
					.map((f, i) => ({ f, s: state?.files[i] }))
					.filter(x => x.f.module === m.id && (x.f.option ?? 'on') === value);
			const values = m.options.length
				? m.options
				: [{ id: 'on', title: '', notes: '' }];
			return {
				id: m.id,
				title: m.title,
				notes: m.notes,
				simple: m.options.length === 0,
				values: values.map(o => ({
					...o,
					size: of(o.id).reduce((n, x) => n + x.f.size, 0),
					here:
						!!state &&
						of(o.id).every(
							x =>
								!!x.s &&
								(x.s.where === 'active' || (x.s.where === 'stored' && x.s.verified))
						),
					active: !!state && of(o.id).some(x => x.s?.where === 'active')
				})),
				value: picked[m.id] ?? 'off',
				blockedBy: m.requires
					.filter(r => resolved[r] === 'off')
					.map(r => def.modules.find(x => x.id === r)?.title ?? r)
			};
		});
	}

	/**
	 * The HD pack is chosen or in the game folder: the render distance has to fit it
	 * (renderDistance.ts). Read from what the window was last told, so Game settings and the
	 * game get the same answer; before the first look at the folder the choice alone counts.
	 */
	hdOn() {
		if (!this.current.loaded) return this.#wish(HD_PACK_ID) === true;
		return isHdPackOn(this.current.packs.find(p => p.id === HD_PACK_ID));
	}

	/**
	 * Everything in the Mods tab the render distance has to fit (renderDistance.ts): the HD pack,
	 * its Ultra textures, and DXVK next to WoW.exe. Read like hdOn() from what the window was last
	 * told. Before the first look at the folder the choices alone count for the pack and its
	 * textures, and DXVK not at all: it raises the limit, so only a file that is really there may.
	 */
	farClipState() {
		const hd = this.hdOn();
		if (!this.current.loaded)
			return {
				hd,
				ultra: hd && this.#choice(HD_PACK_ID)[HD_TEXTURES.module] === HD_TEXTURES.ultra,
				dxvk: false
			};
		return {
			hd,
			ultra: isUltraOn(this.current.packs.find(p => p.id === HD_PACK_ID)),
			dxvk: isDxvkOn(this.current.mods.find(m => m.id === DXVK_MOD_ID))
		};
	}

	/**
	 * A switch of this tab has just changed the game folder (publish() has read it again): the
	 * render distance in WoW.exe and Config.wtf follows at once, not only with the next Play. A
	 * game started without the launcher would otherwise keep a distance the new state does not
	 * survive - DXVK switched off leaves the pack with the 2000 that only DXVK carries, the pack
	 * switched on keeps the 2500 from before (renderDistance.ts). Nothing is written when the
	 * limit in WoW.exe is the right one already, and nothing while the game is running: then the
	 * switch itself waits for the next Play, which does this too.
	 */
	#followRenderDistance() {
		// one after the other, and known to Play: it waits for a run that is already writing
		const run = this.#following.then(async () => {
			const clientDir = Preferences.data.clientDir;
			try {
				if (!clientDir || this.#launching) return;
				if (await this.#gameRunning(clientDir)) return;
				// Play may have begun while the process list was being read
				if (this.#launching) return;
				const state = this.farClipState();
				if (await alignFarClipLimit(state)) await patchConfig(undefined, state);
			} catch (e) {
				Logger.error('Render distance: could not follow the switch', e);
			}
		});
		this.#following = run;
		return run;
	}

	/**
	 * Play is preparing a start, from beforeLaunch() to afterLaunch(). It brings the render
	 * distance in line itself and writes Config.wtf with the sign-in ticket; a follow-up of a
	 * switch that ended at the same moment (a download just finished) would write Config.wtf
	 * again without the ticket, or WoW.exe while the game is starting. So none begins meanwhile, and
	 * one that is already writing is waited for.
	 */
	#launching = false;
	#following: Promise<void> = Promise.resolve();

	/** The start Play prepared with beforeLaunch() is over: started, refused or failed. */
	afterLaunch() {
		this.#launching = false;
	}

	async #saveCache() {
		await fs.writeJSON(this.#cachePath, this.#cache).catch(() => undefined);
	}

	#fail(id: string, e: unknown) {
		if (e instanceof PackError && e.code === 'aborted') return;
		Logger.error(`Pack ${id}:`, e);
		this.#errors.set(
			id,
			e instanceof PackError
				? { code: e.code, message: e.message }
				: { code: 'failed', message: 'It did not work. See the launcher log.' }
		);
	}

	/** Reads the folder and tells the window. */
	async publish() {
		const clientDir = Preferences.data.clientDir;
		const packs: PackStatus[] = [];
		for (const def of this.#defs) {
			const wish = this.#wish(def.id);
			const choice = this.#choice(def.id);
			const base = {
				id: def.id,
				title: def.title,
				notes: def.notes,
				credit: def.credit,
				wish,
				offered: this.#offered.has(def.id),
				error: this.#errors.get(def.id)
			};
			const size = def.files.reduce((n, f) => n + f.size, 0);
			const nothing = () =>
				packs.push({
					...base,
					size,
					have: 0,
					state: 'absent',
					modules: this.#modules(def, choice)
				});
			if (!clientDir || !(await fs.pathExists(path.join(clientDir, 'Data')))) {
				nothing();
				continue;
			}
			try {
				const s = await inspectPack(def, clientDir, this.#cache, undefined, choice);
				// The game loads the pack as soon as archives and DLL are in place, even while they
				// are not yet the chosen ones (changed while the game was running, or a part still on its way).
				const loaded = s.helper.present && s.helper.listed && s.active > 0;
				const state = loaded
					? 'on'
					: !s.active && (s.empty ? s.complete : s.usable)
					? 'ready'
					: s.bytesHave
					? 'incomplete'
					: 'absent';
				const job = this.#job?.id === def.id ? this.#job : undefined;
				const canSwitch = s.usable && !s.empty && !s.on;
				packs.push({
					...base,
					size: s.bytesTotal,
					have: s.bytesHave,
					state,
					changing: !job && state === 'on' && wish !== false && canSwitch,
					empty: s.empty,
					modules: this.#modules(def, choice, s),
					busy: job?.busy,
					current: job?.current,
					speed: job?.busy === 'download' ? job.meter.rate() : undefined,
					pending:
						!job &&
						((wish === true && canSwitch) || (wish === false && s.active > 0))
				});
			} catch (e) {
				Logger.error(`Pack ${def.id}: could not read the folder`, e);
				nothing();
			}
		}
		const mods: ModStatus[] = [];
		if (clientDir && (await fs.pathExists(path.join(clientDir, 'Data')))) {
			try {
				const mod = this.#modVersion();
				const s = await inspectMod(clientDir, mod);
				const wish = this.#wish(DXVK.id);
				const activeVersion = s.active ? mod.version : s.other;
				const state = activeVersion ? 'on' : s.stored ? 'ready' : 'absent';
				const job = this.#modJob;
				const offered = this.#mods.has(DXVK.id);
				// shown while the server offers it, or while some of it is here to switch off
				if (offered || state !== 'absent')
					mods.push({
						id: 'dxvk',
						version: mod.version,
						versions: DXVK_VERSIONS.map(m => m.version),
						activeVersion,
						state,
						foreign: s.foreign,
						wish,
						size: mod.archiveSize,
						have: job ? job.have : s.partial,
						busy: job ? 'download' : undefined,
						speed: job?.meter.rate(),
						// also true while the other version is still in place of the picked one
						pending:
							!job &&
							((wish === true && s.stored && !s.active) ||
								(wish === false && state === 'on')),
						offered,
						vulkan: await vulkanLoaderPresent(),
						error: this.#errors.get(DXVK.id)
					});
			} catch (e) {
				Logger.error('DXVK: could not read the folder', e);
			}
		}
		let gfx: GfxStatus | undefined;
		if (clientDir && (await fs.pathExists(path.join(clientDir, 'Data')))) {
			try {
				const bundle = await this.#gfx();
				if (bundle) {
					const s = await inspectGfx(clientDir, bundle);
					const wish = this.#wish(GFX.id);
					// also on when a build from before the mod's folder is the one in use
					const on = (s.listed && s.files !== 'none') || s.old;
					gfx = {
						id: 'gfx',
						version: bundle.version,
						state: on ? 'on' : s.files === 'none' ? 'absent' : 'ready',
						foreign: s.old || s.files === 'foreign',
						outdated: s.files === 'older',
						wish,
						pending: (wish === true && !on) || (wish === false && on),
						dxvk: mods.some(m => m.id === 'dxvk' && m.state === 'on'),
						loader: s.loader,
						update: this.#gfxUpdate,
						error: this.#errors.get(GFX.id)
					};
				}
			} catch (e) {
				Logger.error('Graphics mod: could not read the folder', e);
			}
		}
		// a pack the server no longer lists and none of which is here is not shown
		this.status = {
			loaded: true,
			packs: packs.filter(p => p.offered || p.state !== 'absent'),
			mods,
			gfx
		};
	}

	/**
	 * The server's list. Without a response the last list stays in use, so an installed pack can
	 * still be switched and removed; only fetching needs the pack to be offered right now.
	 */
	async refresh() {
		const allowLoopback = ['development', 'test'].includes(import.meta.env.MODE);
		let offered: PackDef[] | undefined;
		let offeredMods: string[] | undefined;
		try {
			const r = await fetch(`${SERVER}/packs.json`, { timeout: LIST_TIMEOUT_MS });
			// a backend from before the packs responds with 404: nothing is offered
			if (r.status === 404) {
				offered = [];
				offeredMods = [];
			} else if (!r.ok) throw Error(`HTTP ${r.status} for packs.json`);
			else {
				const body = (await r.json()) as { mods?: unknown } | null;
				// only names of mods this launcher knows; what a mod is stays fixed in packsCore.ts
				const named = body?.mods;
				offeredMods = Array.isArray(named)
					? named.filter(m => m === DXVK.id || m === GFX.id)
					: [];
				const { packs, refused } = parsePackList(body, { allowLoopback, ownServer: SERVER });
				refused.forEach(why => Logger.warn(`Pack refused, ${why}`));
				// packs.json says WHICH packs are offered; what each one is (files, sizes, SHA-256)
				// comes only from the signed pack-list.json (since 1.4.1)
				offered = packs.length
					? await signedPackDefs(httpGet, SERVER, packs.map(p => p.id), allowLoopback)
					: [];
			}
		} catch (e) {
			Logger.warn('Could not get the pack list', e);
		}

		let known: PackDef[] = [];
		let knownMods: string[] = [];
		try {
			const saved = (await fs.readJSON(this.#listPath)) as { mods?: unknown } | null;
			known = parsePackList(saved, { allowLoopback, ownServer: SERVER }).packs;
			const named = saved?.mods;
			knownMods = Array.isArray(named)
				? named.filter(m => m === DXVK.id || m === GFX.id)
				: [];
		} catch {
			// no list yet
		}
		if (offered) {
			this.#offered = new Set(offered.map(p => p.id));
			// what was offered before stays known, for the files that are already here
			this.#defs = [...offered, ...known.filter(k => !this.#offered.has(k.id))];
			this.#mods = new Set(offeredMods ?? []);
			await fs
				.writeJSON(this.#listPath, { packs: this.#defs, mods: [...this.#mods] })
				.catch(() => undefined);
		} else {
			this.#defs = known;
			this.#mods = new Set(knownMods);
		}

		await this.publish();
		void this.#checkGfx();
	}

	async start() {
		try {
			this.#cache = await fs.readJSON(this.#cachePath);
		} catch {
			this.#cache = {};
		}
		await this.refresh();
		setInterval(() => void this.#checkGfx(), GFX_CHECK_MS).unref();
	}

	async #gameRunning(clientDir: string) {
		return isGameRunning(path.join(clientDir, 'WoW.exe'));
	}

	/** Brings the folder to the player's choice, if the game is closed. */
	async #apply(def: PackDef, clientDir: string) {
		if (await this.#gameRunning(clientDir)) return;
		const wish = this.#wish(def.id);
		await this.#serial(async () => {
			const did =
				wish === true
					? await enablePack(
							def,
							clientDir,
							this.#cache,
							undefined,
							this.#choice(def.id)
					  )
					: wish === false
					? await disablePack(def, clientDir)
					: [];
			did.forEach(d => Logger.log(`Pack ${def.id}: ${d}`));
		});
		// The pack needs considerably more memory than the plain client (1.5 GB after two minutes
		// on the test bench, versus 1.0 GB); without this flag the game stops at 2 GB.
		if (wish === true && !Preferences.data.config.largeAddress) {
			Logger.log(`Pack ${def.id}: switching Large Address Aware on`);
			Preferences.update({
				config: { ...Preferences.data.config, largeAddress: true }
			});
			// this very pack is on now, whatever the window was last told
			await patchExecutable({
				...this.farClipState(),
				hd: def.id === HD_PACK_ID || this.hdOn()
			});
		}
	}

	/** The switch: on fetches what is missing and switches on, off switches off and keeps the files. */
	async set(id: string, on: boolean) {
		const def = this.#defs.find(d => d.id === id);
		const clientDir = Preferences.data.clientDir;
		if (!def || !clientDir) return;
		this.#errors.delete(id);
		this.#setWish(id, on);

		if (this.#job?.id === id) {
			if (on) return;
			this.#job.stop.abort();
		}
		if (!on) {
			try {
				await this.#apply(def, clientDir);
			} catch (e) {
				this.#fail(id, e);
			}
			await this.publish();
			return this.#followRenderDistance();
		}
		if (this.#job) {
			this.#errors.set(id, {
				code: 'failed',
				message: 'Another download is running. Try again when it is done.'
			});
			return this.publish();
		}
		return this.#work(def, clientDir);
	}

	/**
	 * Fetches whatever part of the pack is not here yet (always all of it, whatever is chosen), then
	 * brings the folder to the player's choice. In the background; the window follows via observe().
	 */
	async #work(def: PackDef, clientDir: string) {
		const id = def.id;
		const job = {
			id,
			stop: new AbortController(),
			// set by the first file that is checked or fetched; a mere switch shows no progress
			busy: undefined as PackStatus['busy'],
			current: undefined as string | undefined,
			done: 0,
			meter: createSpeedMeter()
		};
		this.#job = job;
		await this.publish();
		// Progress only arrives with data. This keeps the speed honest while none arrives: the
		// same byte count again every second lets it fall to 0 instead of standing still.
		const tick = setInterval(() => {
			if (job.busy !== 'download') return;
			job.meter.add(Date.now(), job.done);
			void this.publish();
		}, 1000);
		// in the background: the window gets its response now, the progress via observe()
		void (async () => {
			try {
				const choice = this.#choice(id);
				const look = () =>
					inspectPack(def, clientDir, this.#cache, undefined, choice);
				const state = await look();
				if (!state.complete) {
					try {
						if (!this.#offered.has(id))
							throw new PackError(
								'changed',
								'This pack is not offered at the moment.'
							);
						const free = await statfs(clientDir)
							.then(s => Number(s.bavail) * Number(s.bsize))
							.catch(() => undefined);
						await fetchPack(def, clientDir, this.#cache, {
							signal: job.stop.signal,
							freeBytes: free,
							choice,
							onProgress: p => {
								job.busy = p.phase;
								job.current = p.name;
								job.done = p.done;
								// checking a file moves no bytes: the speed starts anew with the next download
								if (p.phase === 'download') job.meter.add(Date.now(), p.done);
								else job.meter.reset();
								void this.publish();
							}
						});
					} catch (e) {
						// What is chosen may be here all the same (it is fetched first): then the
						// pack is switched as chosen, and the rest is fetched another time.
						const now = await look();
						if (!now.usable || now.empty) throw e;
						this.#fail(id, e);
					}
				}
				if (this.#job === job) this.#job = undefined;
				await this.#saveCache();
				await this.#apply(def, clientDir);
			} catch (e) {
				this.#fail(id, e);
			} finally {
				clearInterval(tick);
				if (this.#job === job) this.#job = undefined;
				await this.#saveCache();
				await this.publish();
				await this.#followRenderDistance();
			}
		})();
	}

	/**
	 * A part of a pack is switched. Off, the pack only remembers it. On,
	 * the files of the part move between Data and the store: at once, or with the next Play
	 * while the game is running. A part whose files are not here yet is fetched first.
	 */
	async setModule(id: string, moduleId: string, value: string) {
		const def = this.#defs.find(d => d.id === id);
		const clientDir = Preferences.data.clientDir;
		const m = def?.modules.find(x => x.id === moduleId);
		if (!def || !m || !clientDir) return;
		const valid = m.options.length
			? m.options.some(o => o.id === value)
			: value === 'on';
		if (value !== 'off' && !valid) return;
		Preferences.update({
			packModules: {
				...Preferences.data.packModules,
				[id]: { ...this.#choice(id), [moduleId]: value }
			}
		});
		this.#errors.delete(id);
		let on = this.#wish(id);
		if (on === undefined) {
			// the switch was never used, yet the pack may be in the folder (installed by hand):
			// whoever picks its parts here wants the launcher to look after it
			const s = await inspectPack(def, clientDir, this.#cache).catch(() => undefined);
			on = !!s && s.helper.present && s.helper.listed && s.active > 0;
			if (on) this.#setWish(id, true);
		}
		// a pack that is off only remembers; a running download applies the newest choice at its end
		if (!on || this.#job) return this.publish();
		return this.#work(def, clientDir);
	}

	/** Fetches what is still missing from a pack without switching anything the player did not choose. */
	async fetchRest(id: string) {
		const def = this.#defs.find(d => d.id === id);
		const clientDir = Preferences.data.clientDir;
		if (!def || !clientDir || this.#job) return;
		this.#errors.delete(id);
		return this.#work(def, clientDir);
	}

	/**
	 * The switch of a DLL mod (DXVK): on fetches the file if it is not here yet and puts it next to
	 * WoW.exe, off removes it from there and keeps the fetched copy. While the game is running only the
	 * choice is saved (the game holds the file open); the next Play applies it.
	 */
	async setMod(id: string, on: boolean) {
		const clientDir = Preferences.data.clientDir;
		if (id !== DXVK.id || !clientDir) return;
		this.#errors.delete(id);
		this.#setWish(id, on);
		const mod = this.#modVersion();
		const apply = async () => {
			if (await this.#gameRunning(clientDir)) return;
			await this.#serial(async () => {
				const did = on
					? await enableMod(clientDir, mod)
					: await disableMod(clientDir, mod);
				did.forEach(d => Logger.log(`DXVK ${mod.version}: ${d}`));
			});
		};
		if (!on) {
			this.#modJob?.stop.abort();
			try {
				await apply();
			} catch (e) {
				this.#fail(id, e);
			}
			await this.publish();
			return this.#followRenderDistance();
		}
		if (this.#modJob) return;
		const job = { stop: new AbortController(), have: 0, meter: createSpeedMeter() };
		this.#modJob = job;
		await this.publish();
		const tick = setInterval(() => {
			job.meter.add(Date.now(), job.have);
			void this.publish();
		}, 1000);
		void (async () => {
			try {
				if (!(await inspectMod(clientDir, mod)).stored) {
					if (!this.#mods.has(id))
						throw new PackError('changed', 'DXVK is not offered at the moment.');
					await fetchMod(clientDir, {
						mod,
						signal: job.stop.signal,
						onBytes: have => {
							job.have = have;
							job.meter.add(Date.now(), have);
							void this.publish();
						}
					});
				}
				if (this.#modJob === job) this.#modJob = undefined;
				await apply();
			} catch (e) {
				this.#fail(id, e);
			} finally {
				clearInterval(tick);
				if (this.#modJob === job) this.#modJob = undefined;
				await this.publish();
				await this.#followRenderDistance();
			}
		})();
	}

	/**
	 * The player picks another version of a DLL mod (DXVK). Switched off, only the pick is saved.
	 * Switched on, the picked version is fetched if it is not here and takes the other one's
	 * place: at once, or with the next Play while the game is running.
	 */
	async setModVersion(id: string, version: string) {
		const clientDir = Preferences.data.clientDir;
		if (id !== DXVK.id || !clientDir || this.#modJob) return;
		if (!DXVK_VERSIONS.some(m => m.version === version)) return;
		if (this.#modVersion().version === version) return;
		Preferences.update({
			modVersions: { ...Preferences.data.modVersions, [id]: version }
		});
		this.#errors.delete(id);
		let on = this.#wish(id);
		if (on === undefined) {
			// the switch was never used here, yet a file of ours may be in the folder
			const s = await inspectMod(clientDir, this.#modVersion()).catch(() => undefined);
			on = !!s && (s.active || !!s.other);
		}
		if (on) return this.setMod(id, true);
		return this.publish();
	}

	/**
	 * The switch of the graphics mod: on puts this launcher's files next to WoW.exe (a build placed
	 * by hand stays unless `replace` asks for the launcher's own) and names the DLL in dlls.txt, off
	 * takes that line out - the game is the plain client again, the files and the player's settings
	 * stay. While the game is running only the choice is saved; the next Play applies it.
	 */
	async setGfx(on: boolean, replace = false) {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir) return;
		this.#errors.delete(GFX.id);
		this.#setWish(GFX.id, on);
		try {
			const bundle = await this.#gfx();
			if (await this.#gameRunning(clientDir)) {
				if (replace)
					this.#errors.set(GFX.id, {
						code: 'gameRunning',
						message: 'Close the game first, then replace the files.'
					});
			} else
				await this.#serial(async () => {
					const did = !on
						? await disableGfx(clientDir)
						: bundle
							? await enableGfx(clientDir, bundle, replace)
							: [];
					did.forEach(d => Logger.log(`Graphics mod: ${d}`));
				});
		} catch (e) {
			this.#fail(GFX.id, e);
		}
		return this.publish();
	}

	/** Stops a download and keeps what has arrived; the switch continues it. */
	async pause(id: string) {
		if (this.#job?.id === id) this.#job.stop.abort();
	}

	/** Switches the pack off and frees its space. */
	async remove(id: string) {
		const def = this.#defs.find(d => d.id === id);
		const clientDir = Preferences.data.clientDir;
		if (!def || !clientDir) return;
		this.#errors.delete(id);
		if (await this.#gameRunning(clientDir)) {
			this.#errors.set(id, {
				code: 'gameRunning',
				message: 'Close the game first, then remove the files.'
			});
			return this.publish();
		}
		if (this.#job?.id === id) this.#job.stop.abort();
		this.#setWish(id, false);
		try {
			await this.#serial(async () => {
				const did = await removePack(def, clientDir, this.#cache);
				did.forEach(d => Logger.log(`Pack ${id}: ${d}`));
			});
		} catch (e) {
			this.#fail(id, e);
		}
		await this.#saveCache();
		await this.publish();
		await this.#followRenderDistance();
	}

	/**
	 * Play calls this right before WoW starts: applies the choice where that needs no download
	 * and makes sure no pack archive is in Data without its DLL (the crash after the login).
	 * false = do not start; the folder could not be brought into a state the game survives.
	 * Whoever calls this calls afterLaunch() when the start is over, whatever came of it.
	 * `gameRunning`: a game of this folder is running and holds the files - the choice is not applied
	 * now (the next Play with no game open does it), only the check that the folder is safe.
	 */
	async beforeLaunch(gameRunning = false) {
		// from here on the render distance is Play's business (see #launching)
		this.#launching = true;
		await this.#following;
		const clientDir = Preferences.data.clientDir;
		if (!clientDir) return true;
		if (gameRunning) Logger.log('Mods before launch: a game of this folder is running, the choice waits for the next Play');
		else await this.#applyBeforeLaunch(clientDir);
		let safe = true;
		for (const def of this.#defs) {
			try {
				if ((await inspectPack(def, clientDir, this.#cache)).unsafe) {
					safe = false;
					this.#errors.set(def.id, {
						code: 'failed',
						message: gameRunning
							? 'The game was not started: the pack is in the game folder without its DLL. Close the game, then press Play again.'
							: 'The game was not started: the pack is in the game folder without its DLL, and the launcher could not fix that. See the launcher log.'
					});
				}
			} catch (e) {
				Logger.error(`Pack ${def.id}: could not read the folder`, e);
			}
		}
		await this.#saveCache();
		await this.publish();
		return safe;
	}

	/** beforeLaunch(): the player's choice of packs, DXVK and the graphics mod into the folder. */
	async #applyBeforeLaunch(clientDir: string) {
		for (const def of this.#defs) {
			try {
				await this.#serial(async () => {
					const did = await guardPack(
						def,
						clientDir,
						this.#cache,
						this.#wish(def.id),
						undefined,
						this.#choice(def.id)
					);
					did.forEach(d => Logger.log(`Pack ${def.id} before launch: ${d}`));
				});
			} catch (e) {
				Logger.error(`Pack ${def.id}: check before launch failed`, e);
			}
		}
		// DXVK: only the player's choice, nothing the game depends on
		try {
			await this.#serial(async () => {
				const mod = this.#modVersion();
				const did = await guardMod(clientDir, this.#wish(DXVK.id), mod);
				did.forEach(d => Logger.log(`DXVK ${mod.version} before launch: ${d}`));
			});
		} catch (e) {
			Logger.error('DXVK: check before launch failed', e);
		}
		// the graphics mod: the player's choice too; a line in dlls.txt without its DLL is only skipped
		try {
			await this.#serial(async () => {
				const did = await guardGfx(clientDir, this.#wish(GFX.id), await this.#gfx());
				did.forEach(d => Logger.log(`Graphics mod before launch: ${d}`));
			});
		} catch (e) {
			Logger.error('Graphics mod: check before launch failed', e);
		}
	}

	/**
	 * Before a clean re-install: the archives go back into Data\_packs, which the cleaning leaves
	 * alone. The choice stays, so the next Play switches the pack on again.
	 */
	async beforeClean() {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir) return;
		this.#job?.stop.abort();
		// the graphics mod's settings are the player's: they wait in Data\_packs and come back
		try {
			const did = await keepGfxSettings(clientDir);
			did.forEach(d => Logger.log(`Graphics mod before clean re-install: ${d}`));
		} catch (e) {
			Logger.error('Graphics mod: settings could not be set aside', e);
		}
		for (const def of this.#defs) {
			try {
				await this.#serial(async () => {
					const did = await disablePack(def, clientDir);
					did.forEach(d => Logger.log(`Pack ${def.id} before clean re-install: ${d}`));
				});
			} catch (e) {
				Logger.error(`Pack ${def.id}: could not be set aside`, e);
			}
		}
	}
}

const Packs = new PacksClass();
export default Packs;
