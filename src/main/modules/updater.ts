import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';
import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { formatBytes } from '~common/format';
import { launcherWindow } from '~main/window';

import { ClientHashes } from './clientHashes';
import { downloadClientFile } from './clientFiles';
import { type FetchedManifest, type ManifestEntry, type ManifestResult, fetchManifest } from './clientManifest';
import { readClientVersion } from './clientVersion';
import { patchExecutable } from './exePatches';
import { isGameRunning } from './gameProcess';
import Preferences from './preferences';
import { within } from './safePath';
import StatusFeed from './statusFeed';
import { isPartName, partName, sweepParts } from './updaterCore';

/*
 * Keeps the game folder in sync with the client download: the update server's manifest
 * (website/scripts/build-client.mjs, fetched and checked in clientManifest.ts: signed, and every
 * name a plain file name) lists every file with its SHA1 and size, the check compares the folder
 * with it, and the update fetches what differs. Every folder of the current manifest allows files of
 * the player's own (allowExtra); a folder without that tag holds exactly its listed files, and a
 * `del` entry removes a file that is there. No path it builds leaves the game folder (within()).
 */

/** No manifest to work with: the server is silent, or what it sent is refused. */
const noManifest = (got: Extract<ManifestResult, { ok: false }>): UpdaterStatus => ({
	state: 'serverUnreachable',
	...(got.unsigned
		? {
				message: `The update server's file list could not be verified (${got.unsigned}). Nothing was changed.`
		  }
		: {})
});

/** One thing an update does, in the manifest's order; `at` is the path below the game folder. */
type Step =
	| { kind: 'fetch'; at: string[]; hash: string; size: number }
	| { kind: 'remove'; at: string[] };

/** One file the next update touches, for the list under the Update button. */
export type UpdateFile = {
	path: string;
	size: number;
	change: 'new' | 'changed' | 'removed';
};

type Plan = { steps: Step[]; files: UpdateFile[]; bytes: number };

export type UpdaterStatus = {
	state:
		| 'verifying'
		| 'serverUnreachable'
		| 'noClient'
		| 'updateAvailable'
		| 'updating'
		| 'upToDate'
		/** the game of this folder is running: nothing is compared now, Play starts another window */
		| 'gameRunning'
		| 'failed';
	/** 0 to 1, or -1 while the amount is not known yet */
	progress?: number;
	message?: string;
	/** updateAvailable and updating: what the update brings, sorted by path */
	files?: UpdateFile[];
	/** updateAvailable: found by the check behind Play, not at startup */
	atLaunch?: boolean;
	/** updating: the file in progress and the ones already done */
	current?: string;
	done?: string[];
};

/** Play waits this long at most for the manifest, then starts the client that is there. */
const LAUNCH_CHECK_MS = 5000;
/** The progress inside a big file is reported this often at most. */
const REPORT_EVERY_MS = 250;

const joined = (at: string[]) => path.join(...at);

const bytesIn = (entry: ManifestEntry): number =>
	entry.type === 'file'
		? entry.size
		: entry.type === 'dir'
		? entry.files.reduce((sum, child) => sum + bytesIn(child), 0)
		: 0;

const sameSha1 = (a?: string, b?: string) =>
	!!a && !!b && a.toUpperCase() === b.toUpperCase();

const unsupported = (at: string[]) =>
	Error(
		`The update server lists an archive patch for "${joined(at)}.mpq", which this launcher does not apply.`
	);

/** Interface\AddOns\<name> */
const isAddonFolder = (at: string[]) =>
	at.length === 3 &&
	at[0].toLowerCase() === 'interface' &&
	at[1].toLowerCase() === 'addons';

/** A folder with .git belongs to git (a developer's checkout, an addon of the Addons tab). */
const isGitCopy = (full: string) => fs.pathExists(path.join(full, '.git'));

const isReadOnly = async (full: string) => {
	const stat = await fs.stat(full).catch(() => null);
	return !!stat && !(stat.mode & fs.constants.S_IWUSR);
};

/** Free bytes on the drive of the game folder; a folder still to be made counts by its parent. */
const freeSpace = async (dir: string) => {
	let probe = path.resolve(dir);
	while (!(await fs.pathExists(probe)) && path.dirname(probe) !== probe)
		probe = path.dirname(probe);
	try {
		const stats = await statfs(probe);
		return Number(stats.bavail) * Number(stats.bsize);
	} catch (e) {
		Logger.warn(`Could not tell the free space on ${probe}`, e);
		// unknown space does not stop the update: the check only advises
		return Number.POSITIVE_INFINITY;
	}
};

const byPath = (files: UpdateFile[]) =>
	files.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));

/** Every file of the manifest as a fetch, every `del` as a removal: a clean or an unchecked update. */
const wholePlan = (root: ManifestEntry, change: 'new' | 'changed'): Plan => {
	const plan: Plan = { steps: [], files: [], bytes: 0 };
	const walk = (entry: ManifestEntry, at: string[]) => {
		if (entry.type === 'mpq') throw unsupported(at);
		if (entry.type === 'dir') {
			for (const child of entry.files) walk(child, [...at, child.name]);
		} else if (entry.type === 'del') {
			plan.steps.push({ kind: 'remove', at });
			plan.files.push({ path: joined(at), size: 0, change: 'removed' });
		} else {
			plan.steps.push({ kind: 'fetch', at, hash: entry.hash, size: entry.size });
			plan.files.push({ path: joined(at), size: entry.size, change });
			plan.bytes += entry.size;
		}
	};
	walk(root, []);
	byPath(plan.files);
	return plan;
};

class UpdaterFeed extends StatusFeed<UpdaterStatus> {
	/** what the last check found, for the update that follows it */
	#plan?: Plan;
	/** digest of the manifest the folder was last compared with */
	#checked?: string;
	readonly #hashes = new ClientHashes(
		path.join(Preferences.userDataDir, 'file-hashes.json'),
		path.join(Preferences.userDataDir, 'cache.json')
	);

	constructor() {
		super({ state: 'failed' });
	}

	/** The taskbar button shows the check and the update, and a failure in red. */
	protected override changed() {
		super.changed();
		const window = launcherWindow();
		if (!window) return;
		const { state, progress = -1 } = this.current;
		if (state === 'failed') window.setProgressBar(1, { mode: 'error' });
		else if (state === 'verifying' || state === 'updating')
			window.setProgressBar(progress < 0 ? 2 : progress, {
				mode: progress < 0 ? 'indeterminate' : 'normal'
			});
		else window.setProgressBar(-1);
	}

	#busy() {
		return this.current.state === 'verifying' || this.current.state === 'updating';
	}

	/**
	 * Play asks this right before the game starts: the launcher often stays open for hours, and
	 * an update published meanwhile went unnoticed. One small request when
	 * nothing changed, the whole check only when the server has another manifest. true = start:
	 * up to date, or the server out of reach (the client that is there stays playable).
	 */
	async checkBeforeLaunch() {
		const got = await fetchManifest(LAUNCH_CHECK_MS);
		// nothing that can be trusted: the client that is there stays playable
		if (!got.ok) return true;
		const fresh = got.manifest;
		if (fresh.digest === this.#checked && this.current.state === 'upToDate') return true;
		Logger.log('The update server has another client manifest, checking before the start...');
		await this.verify({ fresh, atLaunch: true });
		return ['upToDate', 'serverUnreachable', 'gameRunning'].includes(this.current.state);
	}

	async verify({ fresh, atLaunch }: { fresh?: FetchedManifest; atLaunch?: boolean } = {}) {
		if (this.#busy()) return;
		const clientDir = Preferences.data.clientDir;
		if (!clientDir) {
			this.status = { state: 'noClient' };
			return;
		}
		if (os.platform() === 'win32' && clientDir.length > 220) {
			this.status = {
				state: 'failed',
				message:
					'The path of the game folder is too long for the game files. Choose a folder with a shorter path.'
			};
			return;
		}
		// the game of this folder holds its files: they are compared with the next Play, or when
		// the game this launcher started ends
		if (await isGameRunning(path.join(clientDir, 'WoW.exe'))) {
			Logger.log('WoW is running from this folder, its files will be compared once it is closed');
			this.status = { state: 'gameRunning' };
			return;
		}

		Logger.log(`Comparing the game folder ${clientDir} with the update server...`);
		this.status = { state: 'verifying', progress: -1, message: 'Looking for updates...' };
		try {
			let manifest = fresh;
			if (!manifest) {
				const got = await fetchManifest();
				if (!got.ok) {
					// what an earlier check planned is not done on the strength of a list refused now
					this.#plan = undefined;
					this.status = noManifest(got);
					return;
				}
				manifest = got.manifest;
			}
			this.#plan = undefined;
			await this.#hashes.open(clientDir);
			const plan = await this.#compare(manifest.root, clientDir).finally(() =>
				this.#hashes.save().catch(e => Logger.warn('Could not save the file hashes', e))
			);

			const free = await freeSpace(clientDir);
			if (plan.bytes > free) {
				this.status = {
					state: 'failed',
					message: `Not enough disk space. Required: ${formatBytes(plan.bytes)}, Available: ${formatBytes(free)}`
				};
				return;
			}

			this.#checked = manifest.digest;
			if (!plan.steps.length) {
				this.status = { state: 'upToDate', progress: 1 };
				return;
			}
			this.#plan = plan;
			Logger.log(
				`The update brings ${plan.files.length} changes (${formatBytes(plan.bytes)}):\n\t${plan.files
					.map(f => `${f.change} ${f.path}`)
					.join('\n\t')}`
			);
			this.status = {
				state: 'updateAvailable',
				message: formatBytes(plan.bytes),
				files: plan.files,
				atLaunch
			};
		} catch (e) {
			const message = e instanceof Error ? e.message : 'The check failed';
			Logger.error(`Comparing the game folder failed: ${message}`, e);
			this.status = { state: 'failed', message };
		}
	}

	/** Compares the folder with the manifest, entry by entry; the result is what an update does. */
	async #compare(root: ManifestEntry, clientDir: string): Promise<Plan> {
		const plan: Plan = { steps: [], files: [], bytes: 0 };
		const total = Math.max(1, bytesIn(root));
		let compared = 0;
		const removal = (at: string[]) => {
			plan.steps.push({ kind: 'remove', at });
			plan.files.push({ path: joined(at), size: 0, change: 'removed' });
		};

		const visit = async (entry: ManifestEntry, at: string[]): Promise<void> => {
			const full = within(clientDir, at);
			if (entry.type === 'mpq') throw unsupported(at);

			if (entry.type === 'del') {
				// only a file that is there is a change: a `del` whose file is gone left a 0 B
				// update standing for ever and held Play back (2026-11-12, test-updater-builtin.mjs)
				if ((await fs.pathExists(full)) && !(await isGitCopy(full))) removal(at);
				return;
			}

			if (entry.type === 'file') {
				this.status = {
					state: 'verifying',
					progress: compared / total,
					message: `Verifying: "${joined(at)}"...`
				};
				const have = await this.#hashes.sha1(clientDir, joined(at));
				compared += entry.size;
				if (sameSha1(have, entry.hash)) return;
				// an entry with a version may be newer on disk (WoW.exe after the game settings)
				if (have && entry.version !== undefined) {
					const { mtimeMs } = await fs.stat(full);
					if (entry.version <= mtimeMs) return;
				}
				plan.steps.push({ kind: 'fetch', at, hash: entry.hash, size: entry.size });
				plan.files.push({ path: joined(at), size: entry.size, change: have ? 'changed' : 'new' });
				plan.bytes += entry.size;
				return;
			}

			// an addon folder that is a git working copy is never overwritten from the download;
			// players get the addon without .git
			if (isAddonFolder(at) && (await isGitCopy(full))) {
				compared += bytesIn(entry);
				return;
			}
			const first = plan.steps.length;
			for (const child of entry.files) await visit(child, [...at, child.name]);

			// the folder's unfinished downloads that this update continues; any other part here
			// is left over (its file changed again, left the manifest or arrived another way)
			const continued = plan.steps
				.slice(first)
				.flatMap(s =>
					s.kind === 'fetch' && s.at.length === at.length + 1
						? [partName(s.at[at.length], s.hash)]
						: []
				);
			const stale = await sweepParts(full, continued);
			if (stale.length)
				Logger.log(
					`Removed unfinished downloads nothing continues from "${joined(at)}": ${stale.join(', ')}`
				);

			if (entry.tags?.includes('allowExtra') || !(await fs.pathExists(full))) return;
			const listed = new Set(entry.files.map(f => f.name.toLowerCase()));
			for (const name of await fs.readdir(full))
				if (!isPartName(name) && !listed.has(name.toLowerCase())) removal([...at, name]);
		};

		await visit(root, []);
		byPath(plan.files);
		return plan;
	}

	async update(clean = false) {
		if (this.#busy()) return;
		const clientDir = Preferences.data.clientDir;
		if (!clientDir) {
			this.status = { state: 'noClient' };
			return;
		}
		if (await isGameRunning(path.join(clientDir, 'WoW.exe'))) {
			this.status = {
				state: 'failed',
				message: 'WoW is running from this folder. Close it, then update.'
			};
			return;
		}
		// Clean re-install empties the folder: only one that holds the game, never one that was named
		// by mistake (or by a window someone else controlled). The game's WoW.exe names itself
		// "1.18.1 (7272)", the plain 1.12 client "1.12.1 (5875)" (clientVersion.ts).
		if (clean && !/^1\.\d{1,2}\.\d+ \(\d{4}\)$/.test((await readClientVersion(clientDir)) ?? '')) {
			Logger.warn(`Clean re-install refused: ${clientDir} holds no WoW.exe of the game`);
			this.status = {
				state: 'failed',
				message:
					'Clean re-install empties only a folder that holds the game (its WoW.exe). Check the game folder in the settings.'
			};
			return;
		}

		Logger.log(`Updating the game folder ${clientDir}${clean ? ' (clean re-install)' : ''}...`);
		this.status = { state: 'updating', progress: -1, message: 'Preparing files...' };
		try {
			// The manifest comes before anything is removed: a clean re-install once emptied the
			// folder first and only then found the server silent.
			let plan = clean ? undefined : this.#plan;
			let manifest: FetchedManifest | null = null;
			if (!plan) {
				const got = await fetchManifest();
				if (!got.ok) {
					this.status = noManifest(got);
					return;
				}
				manifest = got.manifest;
				plan = wholePlan(manifest.root, clean ? 'new' : 'changed');
			}
			await this.#hashes.open(clientDir);
			await this.#run(plan, clientDir, clean);
			if (manifest) this.#checked = manifest.digest;
		} catch (e) {
			Logger.error('The update failed', e);
			this.status = {
				state: 'failed',
				message: e instanceof Error ? e.message : 'The update failed'
			};
		} finally {
			await this.#hashes.save().catch(e => Logger.warn('Could not save the file hashes', e));
		}
	}

	async #run(plan: Plan, clientDir: string, clean: boolean) {
		const { files } = plan;
		const done: string[] = [];
		let current: string | undefined;
		let progress = 0;
		const show = (message: string, at = progress) => {
			progress = at;
			this.status = { state: 'updating', progress, message, files, current, done: [...done] };
		};

		if (clean) {
			show('Cleaning up old files...', -1);
			await this.#wipe(clientDir);
			progress = 0;
		}

		// +1: the bar reaches its end only once everything is done
		const total = plan.bytes + 1;
		let finished = 0;
		let exeChanged = false;
		for (const step of plan.steps) {
			const rel = joined(step.at);
			const full = within(clientDir, step.at);
			current = rel;

			if (step.kind === 'remove') {
				if (await isGitCopy(full)) {
					Logger.log(`Not removing "${full}": it is a git working copy`);
					continue;
				}
				if (await isReadOnly(full))
					throw Error(`Failed to delete "${full}" because it's read-only.`);
				await fs.remove(full);
				this.#hashes.forget(rel);
				done.push(rel);
				show(`Removing: "${rel}"...`);
				continue;
			}

			const message = `Downloading: "${rel}"...`;
			show(message, finished / total);
			if (await isReadOnly(full))
				throw Error(`Failed to update "${full}" because it's read-only.`);
			// what a continued part already holds is reported first, then each chunk
			let received = 0;
			let reported = 0;
			await downloadClientFile(step.at, full, { hash: step.hash, size: step.size }, n => {
				received += n;
				const now = Date.now();
				if (now - reported < REPORT_EVERY_MS) return;
				reported = now;
				show(message, (finished + Math.min(received, step.size)) / total);
			});
			await this.#hashes.written(clientDir, rel, step.hash);
			finished += step.size;
			done.push(rel);
			if (step.at.length === 1 && step.at[0].toLowerCase() === 'wow.exe') exeChanged = true;
		}

		if (exeChanged) {
			// the game settings go into the new exe; the render-distance limit that depends on the
			// Mods tab is set by the next Play (Packs imports this module, so it is not asked here)
			await patchExecutable();
			Preferences.update({ version: await readClientVersion(clientDir) });
		}

		this.#plan = undefined;
		current = undefined;
		// the list stays, so the player still sees what just arrived
		this.status = { state: 'upToDate', progress: 1, files, done: [...done] };
	}

	/**
	 * A clean re-install empties the game folder first. It keeps the portable launcher itself and
	 * its .launcher folder (settings, sign-in), and Data\_packs: the Mods tab's store, some ten
	 * gigabytes from another server, whose packs the caller has switched off before.
	 */
	async #wipe(clientDir: string) {
		const keep = new Set(
			[
				path.basename(app.getPath('exe')),
				process.env.PORTABLE_EXECUTABLE_FILE && path.basename(process.env.PORTABLE_EXECUTABLE_FILE),
				process.env.PORTABLE_EXECUTABLE_DIR && '.launcher'
			]
				.filter((name): name is string => !!name)
				.map(name => name.toLowerCase())
		);
		for (const name of await fs.readdir(clientDir)) {
			if (keep.has(name.toLowerCase())) continue;
			const full = path.join(clientDir, name);
			const store = path.join(full, '_packs');
			if (name.toLowerCase() === 'data' && (await fs.pathExists(store))) {
				for (const inner of await fs.readdir(full))
					if (inner.toLowerCase() !== '_packs')
						await fs.rm(path.join(full, inner), { recursive: true, force: true });
				continue;
			}
			await fs.rm(full, { recursive: true, force: true });
		}
		this.#hashes.clear();
	}
}

const Updater = new UpdaterFeed();
export default Updater;
