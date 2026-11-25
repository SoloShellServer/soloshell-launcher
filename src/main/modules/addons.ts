import path from 'node:path';

import fs from 'fs-extra';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import fetch from 'node-fetch';
import Logger from 'electron-log/main';

import { type AddonData, type TocData } from '~common/schemas';
import { SERVER } from '~main/server';

import {
	PatchError,
	type StatusRow,
	applyCatalogPatch,
	ownPatchedRows,
	patchId,
	patchedFiles,
	readPatchMarker
} from './addonPatch';
import {
	type Collection,
	type CollectionAddon,
	type GitCatalogEntry,
	fetchCatalog,
	fetchCollectionFiles
} from './addonCatalog';
import { collectionUrl, stageFiles } from './addonsCore';
import { describeProgress, runGitTask } from './gitTasks';
import { httpGet } from './packsCore';
import Preferences from './preferences';
import { inside, isPlainName } from './safePath';
import StatusFeed from './statusFeed';

/*
 * The Addons tab: what is in Interface\AddOns, the catalog the update server offers, and
 * installing, updating and removing. Two kinds of catalog addons:
 *  - git addons (website/server/launcher/addons.ts): cloned, and updated only while they are
 *    purely behind their repository, never over anything of the player's own; the catalog may
 *    carry a patch of ours for one (addonPatch.ts)
 *  - the classic collection the backend mirrors: fetched file by file over HTTP into a staging
 *    folder, each file checked, then swapped in whole; a marker file records the version
 */

export type AddonsStatus = {
	state: 'verifying' | 'done';
	/** what is in the folder, by folder name */
	addons: Record<string, AddonData>;
	/** what the catalog offers */
	available: AddonData[];
};

/** What the launcher leaves in a folder it installed from the collection. */
const COLLECTION_MARKER = '.soloshell-addon.json';
type CollectionMarker = { source: 'server'; hash: string; installed: string };

/**
 * A git host's .toc and preview page go through node-fetch (redirects, compression); its
 * `timeout` covers the response and reading it. Without it a silent host would hold the tab.
 */
const GIT_HOST_TIMEOUT_MS = 10_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One repository, however its address is written. */
const sameRepository = (a?: string, b?: string) => {
	const canonical = (url?: string) =>
		(url ?? '').trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
	return !!a && canonical(a) === canonical(b);
};

/** The `## Key: value` header of a .toc; the key ends at the first colon, URLs stay whole. */
const parseToc = (text: string): TocData => {
	const fields: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		const m = /^##\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(line);
		if (m) fields[m[1]] = m[2];
	}
	return fields as TocData;
};

const readToc = async (dir: string, folder: string) =>
	parseToc(await fs.readFile(path.join(dir, `${folder}.toc`), 'utf8'));

/**
 * WoW writes Interface\AddOns\<name>\<name>.pub for each addon it loads from its own archives
 * (Blizzard_*, the client's built-in ones): a folder with that key and no .toc is part of the
 * client, not an addon anybody installed.
 */
const isClientKeyFolder = async (dir: string, folder: string) =>
	!(await fs.pathExists(path.join(dir, `${folder}.toc`))) &&
	(await fs.pathExists(path.join(dir, `${folder}.pub`)));

type ManifestDir = { name: string; type: string; files?: ManifestDir[] };

/**
 * The addon folders the client download brings (manifest.json, saved by the updater): the game
 * update keeps them current, so this tab neither updates nor removes them.
 */
const addonsOfTheDownload = async () => {
	try {
		const { root } = (await fs.readJSON(
			path.join(Preferences.userDataDir, 'manifest.json')
		)) as { root?: ManifestDir };
		const child = (dir: ManifestDir | undefined, name: string) =>
			dir?.files?.find(f => f.type === 'dir' && same(f.name, name));
		const folders = child(child(root, 'Interface'), 'AddOns')?.files ?? [];
		return new Set(
			folders
				.filter(f => f.type === 'dir' && f.files?.some(t => same(t.name, `${f.name}.toc`)))
				.map(f => f.name.toLowerCase())
		);
	} catch {
		return new Set<string>();
	}
};

/** The .toc of a catalog addon, read from its git host; undefined when that fails. */
const remoteToc = async (entry: GitCatalogEntry) => {
	const base = entry.git.replace(/\.git$/, '');
	try {
		const r = await fetch(`${base}/raw/${entry.branch ?? 'master'}/${entry.name}.toc`, {
			timeout: GIT_HOST_TIMEOUT_MS
		});
		return r.ok ? parseToc(await r.text()) : undefined;
	} catch (e) {
		Logger.warn(`The .toc of "${entry.name}" could not be read from its host`, e);
		return undefined;
	}
};

/**
 * isomorphic-git compares bytes and knows no core.autocrlf, so a repository cloned with Git for
 * Windows (CRLF in every text file) looked changed forever. True when each changed file differs
 * from HEAD in its line endings alone; new, deleted, staged or binary changes still count.
 */
const onlyLineEndings = async (dir: string, rows: StatusRow[]) => {
	const unified = (bytes: Uint8Array) =>
		Buffer.from(bytes).toString('latin1').replace(/\r\n/g, '\n');
	try {
		const head = await git.resolveRef({ fs, dir, ref: 'HEAD' });
		for (const [file, inHead, inWorkdir, inStage] of rows) {
			if (inHead !== 1 || inWorkdir !== 2 || inStage !== 1) return false;
			const local = await fs.readFile(path.join(dir, file));
			if (local.includes(0)) return false;
			const { blob } = await git.readBlob({ fs, dir, oid: head, filepath: file });
			if (unified(local) !== unified(blob)) return false;
		}
		return true;
	} catch (e) {
		Logger.warn(`Could not compare the line endings in ${dir}`, e);
		return false;
	}
};

/** The required libraries a .toc names (most classic addons need one, Ace2 for instance). */
const requirements = (addon?: AddonData) =>
	(addon?.toc?.Dependencies ?? '').split(/[,\s]+/).filter(Boolean);

class AddonsFeed extends StatusFeed<AddonsStatus> {
	/** the catalog as the last check fetched it */
	#gitCatalog: GitCatalogEntry[] = [];
	#collection: Collection | null = null;

	constructor() {
		super({ state: 'done', addons: {}, available: [] });
	}

	/** Interface\AddOns, or one folder in it: a plain name only (safePath.ts), whoever asked for it. */
	#folderOf(clientDir: string, folder = '') {
		const root = path.join(clientDir, 'Interface', 'AddOns');
		return folder ? inside(root, [folder]) : root;
	}

	#put(folder: string, data?: AddonData) {
		const addons = { ...this.current.addons };
		if (data) addons[folder] = data;
		else delete addons[folder];
		this.status = { ...this.current, addons };
	}

	#progress(folder: string, data: AddonData) {
		return (p: Parameters<typeof describeProgress>[0]) =>
			this.#put(folder, { ...data, progress: describeProgress(p) });
	}

	#catalogEntry(folder: string) {
		return this.#gitCatalog.find(entry => same(entry.name, folder));
	}

	#collectionEntry(folder: string) {
		return this.#collection?.addons.find(entry => same(entry.folder, folder));
	}

	/** The catalog's own title and notes over the .toc's. */
	#titled<T extends TocData | undefined>(folder: string, toc: T): T {
		const entry = this.#catalogEntry(folder);
		if (!toc || !entry || (!entry.title && !entry.notes)) return toc;
		return {
			...toc,
			...(entry.title ? { Title: entry.title } : {}),
			...(entry.notes ? { Notes: entry.notes } : {})
		};
	}

	/** Our patch for an addon, only for a copy of the catalog's own repository (not a fork). */
	#patchFor(folder: string, url?: string) {
		const entry = this.#catalogEntry(folder);
		return entry?.patch && sameRepository(entry.git, url) ? entry.patch : undefined;
	}

	#offerOf(addon: CollectionAddon): AddonData {
		const source = this.#collection?.source;
		const entryPath = addon.entry.split('/').map(encodeURIComponent).join('/');
		return {
			status: 'available',
			source: 'server',
			folder: addon.folder,
			toc: addon.toc,
			hash: addon.hash,
			size: addon.size,
			files: addon.files,
			sourceUrl:
				source && `${source.repo.replace(/\.git$/, '')}/tree/${source.commit}/${entryPath}`
		};
	}

	/** A git address the player typed: the repository, and the picture its page shows. */
	async checkGitUrl(url: string) {
		const gitUrl = url.endsWith('.git') ? url : `${url}.git`;
		// the repository's name becomes the folder in Interface\AddOns: one plain name only
		if (!isPlainName(gitUrl.replace(/\.git$/, '').split('/').pop())) return null;
		try {
			await git.getRemoteInfo({ http, url: gitUrl });
		} catch {
			// null, not undefined: react-query refuses a query that resolves to undefined
			return null;
		}
		// the picture is an extra: a slow or missing page must not make it "no repository"
		const preview = await fetch(url, { timeout: GIT_HOST_TIMEOUT_MS })
			.then(r => r.text())
			.then(page => /property="og:image" content="([^"]*)"/.exec(page)?.[1])
			.catch(() => undefined);
		const addon: AddonData = {
			status: 'available',
			source: 'git',
			folder: gitUrl.replace(/\.git$/, '').split('/').pop() ?? gitUrl,
			git: gitUrl,
			preview
		};
		return addon;
	}

	async verify() {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir || this.current.state !== 'done') return;
		this.status = { ...this.current, state: 'verifying' };
		try {
			await this.#survey(clientDir);
		} catch (e) {
			Logger.error('The addon check failed', e);
		} finally {
			// never left on 'verifying': the whole tab would be dead until a restart
			this.status = { ...this.current, state: 'done' };
		}
	}

	async #survey(clientDir: string) {
		const root = this.#folderOf(clientDir);
		await fs.ensureDir(root);
		const folders: string[] = [];
		for (const entry of await fs.readdir(root, { withFileTypes: true })) {
			// '.' folders are the launcher's own staging copies (#fromCollection)
			if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('Blizzard_'))
				continue;
			if (await isClientKeyFolder(path.join(root, entry.name), entry.name)) continue;
			folders.push(entry.name);
		}

		const catalog = await fetchCatalog(httpGet, SERVER);
		this.#gitCatalog = catalog.git;
		this.#collection = catalog.collection;
		const gitOffers = await Promise.all(
			catalog.git.map(
				async (entry): Promise<AddonData> => ({
					status: 'available',
					source: 'git',
					folder: entry.name,
					git: entry.git,
					branch: entry.branch,
					toc: this.#titled(entry.name, await remoteToc(entry))
				})
			)
		);
		this.status = {
			state: 'verifying',
			addons: Object.fromEntries(
				folders.map(folder => [folder, { status: 'fetching' as const, folder }])
			),
			available: [
				...gitOffers,
				...(catalog.collection?.addons ?? []).map(addon => this.#offerOf(addon))
			]
		};

		const fromDownload = await addonsOfTheDownload();
		for (const folder of folders)
			this.#put(folder, await this.#inspect(path.join(root, folder), folder, fromDownload));
	}

	/** What one folder in Interface\AddOns is, and whether an update is there for it. */
	async #inspect(dir: string, folder: string, fromDownload: Set<string>): Promise<AddonData> {
		if (!(await fs.pathExists(path.join(dir, `${folder}.toc`))))
			return {
				status: 'invalid',
				folder,
				error: `No ${folder}.toc inside, so WoW does not load it. Often the addon sits one folder too deep (a download named like "${folder}-master"), or this is a leftover.`
			};
		const toc = this.#titled(folder, await readToc(dir, folder));

		const marker = (await fs
			.readJSON(path.join(dir, COLLECTION_MARKER))
			.catch(() => null)) as CollectionMarker | null;
		if (marker?.source === 'server') {
			const entry = this.#collectionEntry(folder);
			if (!entry) return { status: 'unknown', source: 'server', folder, toc };
			return {
				...this.#offerOf(entry),
				status: entry.hash === marker.hash ? 'upToDate' : 'outOfDate',
				toc
			};
		}

		const remote = (await git.listRemotes({ fs, dir }).catch(() => []))[0];
		if (!remote) {
			// a repository without a remote is somebody's own, local one: never cloned over
			if (await fs.pathExists(path.join(dir, '.git'))) {
				Logger.log(`Addon "${folder}" is a git repository without a remote, it is left alone`);
				return { status: 'modified', folder, toc };
			}
			if (fromDownload.has(folder.toLowerCase())) return { status: 'bundled', folder, toc };
			const offer = this.#catalogEntry(folder);
			Logger.log(`Addon "${folder}" is not a git repository`);
			return offer
				? { status: 'outOfDate', folder, toc, git: offer.git }
				: { status: 'unknown', folder, toc };
		}

		try {
			return { ...(await this.#inspectGit(dir, folder, remote)), toc };
		} catch (e) {
			Logger.error(`Addon "${folder}" could not be checked`, e);
			return { status: 'invalid', folder, toc, git: remote.url, error: 'Failed to verify' };
		}
	}

	/**
	 * A git addon is updated only while it is purely behind its remote: the update checks the
	 * remote branch out over the folder and removes what the remote does not have. Protected
	 * ('modified') are changes not committed, a branch without counterpart on the remote (a local
	 * fork) and local commits the remote does not have.
	 */
	async #inspectGit(
		dir: string,
		folder: string,
		remote: { remote: string; url: string }
	): Promise<AddonData> {
		await git.fetch({ fs, dir, http });
		const branch = await git.currentBranch({ fs, dir });
		const newestOf = (ref: string) =>
			git
				.log({ fs, dir, ref, depth: 1 })
				.then(commits => commits[0]?.oid ?? null)
				.catch(() => null);
		const [local, upstream] = await Promise.all([
			newestOf(`${branch}`),
			newestOf(`${remote.remote}/${branch}`)
		]);

		// rows [file, HEAD, WORKDIR, STAGE], 1/1/1 = unchanged; what our patch wrote is not a change
		const patchMarker = await readPatchMarker(dir);
		const changedRows = (await git.statusMatrix({ fs, dir })).filter(
			([, inHead, inWorkdir, inStage]) => inHead !== inWorkdir || inWorkdir !== inStage
		);
		const { rest, intact } = await ownPatchedRows(dir, changedRows, patchMarker);
		const ownChanges = rest.length > 0 && !(await onlyLineEndings(dir, rest));

		const result = (status: AddonData['status'], why: string): AddonData => {
			Logger.log(`Addon "${folder}" ${why}`);
			return { status, folder, git: remote.url };
		};
		if (ownChanges) return result('modified', 'has changes of its own, it is not updated');
		if (!local || !upstream)
			return result('modified', `has no counterpart of branch "${branch}" on ${remote.remote}, it is not updated`);
		if (local !== upstream) {
			const behind = await git
				.isDescendent({ fs, dir, oid: upstream, ancestor: local, depth: -1 })
				.catch(() => false);
			if (!behind)
				return result('modified', `has commits ${remote.remote} does not have, it is not updated`);
			// a patched addon whose new version our patch does not fit is held back (#heldBack):
			// said here already, so the tab shows no Update that would do nothing
			const patch = this.#patchFor(folder, remote.url);
			const misfit =
				patch && patchMarker?.applied ? await this.#patchMisfit(dir, upstream, patch) : null;
			return misfit
				? result('heldBack', `is held back, our patch does not fit ${upstream.slice(0, 7)}: ${misfit}`)
				: result('outOfDate', 'has an update');
		}

		// current with its repository; our patch may still be new, another one or gone, or the
		// repository's files were put back
		const patch = this.#patchFor(folder, remote.url);
		const applied =
			patchMarker && patchMarker.commit === local && intact ? patchMarker.patch : null;
		if ((patch ? patchId(patch) : null) === applied) return result('upToDate', 'is up to date');
		// a new patch that does not fit this version either: an update could not bring it
		const misfit = patch ? await this.#patchMisfit(dir, local, patch) : null;
		return misfit
			? result('heldBack', `is current, our new patch does not fit it: ${misfit}`)
			: result('outOfDate', 'is current, our patch for it is not');
	}

	async update(
		folders = Object.values(this.current.addons)
			.filter(addon => addon.status === 'outOfDate')
			.map(addon => addon.folder)
	) {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir || this.current.state !== 'done') return;

		// required libraries the catalog has and the folder lacks come first; optional ones stay
		// the player's choice
		const installed = (name: string) =>
			Object.values(this.current.addons).find(addon => same(addon.folder, name));
		const offered = (name: string) => this.current.available.find(addon => same(addon.folder, name));
		const order: string[] = [];
		const planned = new Set<string>();
		const plan = (name: string) => {
			if (planned.has(name.toLowerCase())) return;
			planned.add(name.toLowerCase());
			const addon = installed(name) ?? offered(name);
			for (const library of requirements(addon)) {
				const offer = offered(library);
				if (offer && !installed(library)) plan(offer.folder);
			}
			order.push(addon?.folder ?? name);
		};
		folders.forEach(plan);
		const extra = order.filter(folder => !folders.includes(folder));
		if (extra.length) Logger.log(`Installing required libraries too: ${extra.join(', ')}`);

		for (const folder of order) await this.#updateOne(clientDir, folder);
	}

	async #updateOne(clientDir: string, folder: string) {
		const now = this.current.addons[folder]?.status;
		if (now === 'downloading') return;
		if (now === 'modified') return Logger.warn(`Addon "${folder}" has changes of its own, not updated`);
		if (now === 'bundled')
			return Logger.warn(`Addon "${folder}" comes with the client, the game update keeps it current`);

		const offer = this.current.available.find(addon => same(addon.folder, folder));
		const data: AddonData = { ...offer, ...this.current.addons[folder], status: 'downloading' };
		this.#put(folder, data);

		if (data.source === 'server') {
			// the catalog's version, not the one being replaced
			const hash = this.#collectionEntry(folder)?.hash ?? data.hash;
			return this.#fromCollection(clientDir, folder, { ...data, hash });
		}

		const dir = this.#folderOf(clientDir, folder);
		const remote = (await git.listRemotes({ fs, dir }).catch(() => []))[0];
		const patch = this.#patchFor(folder, remote?.url ?? data.git);
		try {
			if (!remote) {
				if (!data.git) throw Error('No repository is known for it');
				await runGitTask(
					{ kind: 'clone', dir, url: data.git, ref: data.branch },
					this.#progress(folder, data)
				);
			} else {
				const branch = (await git.currentBranch({ fs, dir })) ?? offer?.branch ?? 'master';
				if (patch && (await this.#heldBack(dir, remote.remote, branch, patch, folder, data)))
					return;
				await runGitTask(
					{ kind: 'pull', dir, remote: remote.remote, branch },
					this.#progress(folder, data)
				);
			}
			await this.#applyPatch(dir, folder, patch);
			const toc = this.#titled(folder, await readToc(dir, folder));
			this.#put(folder, { ...data, toc, status: 'upToDate', progress: undefined });
			Logger.log(`Addon "${folder}" updated`);
		} catch (e) {
			this.#put(folder, { ...data, status: 'invalid', progress: undefined, error: 'Failed to update' });
			Logger.error(`Addon "${folder}" could not be updated`, e);
		}
	}

	async remove(folders: string[]) {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir || this.current.state !== 'done') return;
		for (const folder of folders) {
			if (this.current.addons[folder]?.status === 'bundled') {
				Logger.warn(`Addon "${folder}" comes with the client, it is not removed`);
				continue;
			}
			const dir = this.#folderOf(clientDir, folder);
			if (!(await fs.pathExists(dir))) continue;
			await fs.remove(dir);
			this.#put(folder);
			Logger.log(`Addon "${folder}" removed`);
		}
	}

	/** A git addon from an address the player typed (checkGitUrl). */
	async install(data: AddonData) {
		const clientDir = Preferences.data.clientDir;
		if (!clientDir || !data.git) return;
		const dir = this.#folderOf(clientDir, data.folder);
		try {
			await runGitTask(
				{ kind: 'clone', dir, url: data.git, ref: data.branch },
				this.#progress(data.folder, data)
			);
			await this.#applyPatch(dir, data.folder, this.#patchFor(data.folder, data.git));
			const toc = this.#titled(data.folder, await readToc(dir, data.folder));
			this.#put(data.folder, { ...data, toc, status: 'upToDate', progress: undefined });
			Logger.log(`Addon "${data.folder}" installed`);
		} catch (e) {
			this.#put(data.folder, {
				...data,
				status: 'invalid',
				progress: undefined,
				error: 'Failed to install'
			});
			Logger.error(`Addon "${data.folder}" could not be installed`, e);
		}
	}

	/** After a clone or an update: the catalog's patch into the work tree. */
	async #applyPatch(dir: string, folder: string, patch?: string) {
		const { state, reason } = await applyCatalogPatch(dir, patch);
		if (state === 'applied') Logger.log(`Our patch is applied to addon "${folder}"`);
		if (state === 'unfit')
			Logger.warn(`Our patch does not fit addon "${folder}", it stays as its repository has it: ${reason}`);
	}

	/**
	 * An update our patch does not fit would bring back what the patch took out, so a patched
	 * addon stays as it is until the catalog's patch fits its new version. An addon that is not
	 * patched has nothing to lose and is never held back.
	 */
	async #heldBack(
		dir: string,
		remote: string,
		branch: string,
		patch: string,
		folder: string,
		data: AddonData
	) {
		if (!(await readPatchMarker(dir))?.applied) return false;
		// the check fetched too, but maybe hours ago: what the update would check out now
		await git.fetch({ fs, dir, http, remote });
		const target = await git.resolveRef({ fs, dir, ref: `${remote}/${branch}` });
		const misfit = await this.#patchMisfit(dir, target, patch);
		if (!misfit) return false;
		this.#put(folder, { ...data, status: 'heldBack', progress: undefined, error: undefined });
		Logger.warn(`Addon "${folder}" is held back, our patch does not fit ${target.slice(0, 7)}: ${misfit}`);
		return true;
	}

	/** Why our patch does not fit that commit of the addon; null when it fits. */
	async #patchMisfit(dir: string, commit: string, patch: string) {
		try {
			await patchedFiles(dir, commit, patch);
			return null;
		} catch (e) {
			if (e instanceof PatchError) return e.message;
			throw e;
		}
	}

	/**
	 * Installs or updates a collection addon: every file goes into a staging folder beside it and
	 * is checked against its SHA-1, and only a complete copy takes the addon's place.
	 */
	async #fromCollection(clientDir: string, folder: string, data: AddonData) {
		const dir = this.#folderOf(clientDir, folder);
		const staging = this.#folderOf(clientDir, `.${folder}.soloshell-new`);
		const previous = this.#folderOf(clientDir, `.${folder}.soloshell-old`);
		const hadOne = await fs.pathExists(dir);
		try {
			// only with its signature (addonCatalog.ts): the SHA-1 of every file comes from it
			const files = await fetchCollectionFiles(httpGet, SERVER, folder);

			await fs.remove(staging);
			let arrived = 0;
			const report = () =>
				this.#put(folder, {
					...data,
					status: 'downloading',
					progress: `${Math.round((100 * arrived) / Math.max(1, files.length))}% (${arrived}/${files.length})`
				});
			report();
			await stageFiles(httpGet, rel => collectionUrl(SERVER, folder, rel), files, staging, () => {
				arrived++;
				report();
			});
			const marker: CollectionMarker = {
				source: 'server',
				hash: data.hash ?? '',
				installed: new Date().toISOString()
			};
			await fs.writeJSON(path.join(staging, COLLECTION_MARKER), marker, { spaces: 1 });

			await fs.remove(previous);
			if (hadOne) await fs.move(dir, previous);
			await fs.move(staging, dir);
			await fs.remove(previous);

			const toc = await readToc(dir, folder);
			this.#put(folder, { ...data, toc, status: 'upToDate', progress: undefined, error: undefined });
			Logger.log(`Addon "${folder}" installed from the collection (${files.length} files)`);
		} catch (e) {
			await fs.remove(staging).catch(() => undefined);
			// a swap that stopped halfway gets the old folder back
			if (!(await fs.pathExists(dir)) && (await fs.pathExists(previous)))
				await fs.move(previous, dir).catch(() => undefined);
			const message = e instanceof Error ? e.message : String(e);
			this.#put(folder, {
				...data,
				progress: undefined,
				// a failed update leaves the old version working
				status: hadOne ? 'outOfDate' : 'invalid',
				error: `${hadOne ? 'Update' : 'Install'} failed: ${message}`
			});
			Logger.error(`Addon "${folder}" could not be installed from the collection`, e);
		}
	}
}

const Addons = new AddonsFeed();
export default Addons;
