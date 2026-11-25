import path from 'node:path';

import { app, shell } from 'electron';
import { type UpdateDownloadedEvent, autoUpdater } from 'electron-updater';
import Logger from 'electron-log/main';

import { httpGet } from './packsCore';
import {
	canWriteBeside,
	downloadPortable,
	fetchPortableOffer,
	removeOldPortable,
	swapAfterExit
} from './portableUpdate';
import Preferences from './preferences';
import { checkUpdateFile } from './selfUpdateCheck';
import StatusFeed from './statusFeed';
import { SERVER } from '~main/server';

/**
 * The launcher updating itself, from the same backend as everything else
 * (website/server/launcher: /update/latest.yml, /update/portable.json and the exes).
 *
 * - Installed (soloshell-launcher-setup.exe): electron-updater downloads a new
 *   version in the background; it is installed on quit, or at once from the
 *   "Restart" button, only once selfUpdateCheck.ts has found it to be the installer
 *   the SIGNED latest.yml names (version and SHA-512).
 * - Portable (SoloLauncher.exe): portableUpdate.ts fetches the exe the SIGNED
 *   portable.json names into .launcher\update, checked by SHA-1 and SHA-512;
 *   "Restart" puts it in the place of the running exe and starts it. Where that
 *   cannot work (a folder it may not write to), the notice offers the download page.
 * - Dev (not packaged): does nothing.
 */
export type SelfUpdateStatus =
	| { state: 'idle' }
	| { state: 'downloading'; version: string; percent: number }
	| { state: 'ready'; version: string }
	| { state: 'portable'; version: string; url: string };

/**
 * Where a portable launcher that cannot replace itself sends the player: the site's download page,
 * which names the SHA-256 of each download, not the bare exe.
 */
const DOWNLOAD_PAGE = `${new URL(SERVER).origin}/play`;
const RECHECK_MS = 6 * 60 * 60 * 1000;

/** a > b for dotted versions, compared part by part as numbers (1.10.0 > 1.9.3). */
const isNewer = (a: string, b: string) => {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d) return d > 0;
	}
	return false;
};

class SelfUpdateClass extends StatusFeed<SelfUpdateStatus> {
	#wired = false;
	/** portable: the downloaded, checked exe that Restart puts in place */
	#portableFile?: string;

	constructor() {
		super({ state: 'idle' });
	}

	/** Checks now, and then every few hours; the launcher often stays open while the game is running. */
	start() {
		if (!app.isPackaged) return;
		// what the last portable swap left behind
		const running = process.env.PORTABLE_EXECUTABLE_FILE;
		if (running) void removeOldPortable(running);
		this.check();
		setInterval(() => this.check(), RECHECK_MS);
	}

	async check() {
		if (this.status.state === 'ready' || this.status.state === 'downloading')
			return;
		if (process.env.PORTABLE_EXECUTABLE_DIR) return this.#checkPortable();
		return this.#checkInstalled();
	}

	async #checkPortable() {
		let offer;
		try {
			offer = await fetchPortableOffer(httpGet, SERVER);
		} catch (e) {
			// no signed offer, no update: nothing unchecked is offered
			Logger.warn(`Launcher update check failed: ${e instanceof Error ? e.message : e}`);
			return;
		}
		if (!isNewer(offer.version, app.getVersion())) return;
		Logger.info(`Launcher ${offer.version} is available (running ${app.getVersion()}, portable)`);
		const { version } = offer;
		this.status = { state: 'downloading', version, percent: 0 };
		let received = 0;
		try {
			this.#portableFile = await downloadPortable(
				httpGet,
				SERVER,
				offer,
				path.join(Preferences.userDataDir, 'update'),
				n => {
					received += n;
					const percent = Math.min(100, Math.floor((100 * received) / offer.size));
					if (this.status.state === 'downloading' && percent !== this.status.percent)
						this.status = { state: 'downloading', version, percent };
				}
			);
			Logger.info(`Launcher ${version} downloaded and verified (${this.#portableFile})`);
			this.status = { state: 'ready', version };
		} catch (e) {
			Logger.warn(`Launcher ${version} could not be fetched: ${e instanceof Error ? e.message : e}`);
			this.status = { state: 'portable', version, url: DOWNLOAD_PAGE };
		}
	}

	async #checkInstalled() {
		if (!this.#wired) {
			this.#wired = true;
			autoUpdater.logger = Logger;
			// The URL built into app-update.yml is only a placeholder; the real one
			// comes from .env like every other server address.
			// Differential updates fetch only the changed blocks. One range per request: our backend
			// serves single ranges (206), not the multipart/byteranges of multiple-range requests.
			autoUpdater.setFeedURL({
				provider: 'generic',
				url: `${SERVER}/update`,
				useMultipleRangeRequest: false
			});
			autoUpdater.autoDownload = true;
			// on only for a download that passed the signed check (#downloaded)
			autoUpdater.autoInstallOnAppQuit = false;
			autoUpdater.on('update-available', info => {
				this.status = { state: 'downloading', version: info.version, percent: 0 };
			});
			autoUpdater.on('download-progress', p => {
				if (this.status.state === 'downloading')
					this.status = { ...this.status, percent: Math.floor(p.percent) };
			});
			autoUpdater.on('update-downloaded', info => void this.#downloaded(info));
			autoUpdater.on('error', e => {
				Logger.warn('Launcher update failed', e);
				if (this.status.state === 'downloading') this.status = { state: 'idle' };
			});
		}
		await autoUpdater
			.checkForUpdates()
			.catch(e => Logger.warn('Launcher update check failed', e));
	}

	/** A downloaded installer becomes 'ready' (installed on quit or by Restart) only once it has passed the check. */
	async #downloaded(info: UpdateDownloadedEvent) {
		try {
			await checkUpdateFile(httpGet, SERVER, info.version, info.downloadedFile);
		} catch (e) {
			autoUpdater.autoInstallOnAppQuit = false;
			Logger.error(
				`Launcher ${info.version} was downloaded but will NOT be installed: ${e instanceof Error ? e.message : e}`
			);
			this.status = { state: 'idle' };
			return;
		}
		autoUpdater.autoInstallOnAppQuit = true;
		Logger.info(`Launcher ${info.version} downloaded and verified, will be installed on quit`);
		this.status = { state: 'ready', version: info.version };
	}

	/** Quits, installs (or for the portable launcher: swaps the exe) and starts the new version. */
	async install() {
		if (this.status.state !== 'ready') return;
		const { version } = this.status;
		const running = process.env.PORTABLE_EXECUTABLE_FILE;
		if (!running) {
			Logger.info(`Installing launcher ${version}`);
			autoUpdater.quitAndInstall(true, true);
			return;
		}
		if (!this.#portableFile) return;
		try {
			// the swap needs the exe's folder; without that, the download page instead
			if (!(await canWriteBeside(running))) throw Error(`${path.dirname(running)} cannot be written to`);
			await swapAfterExit(running, this.#portableFile);
		} catch (e) {
			Logger.error(`Launcher ${version} could not take the place of ${running}`, e);
			this.status = { state: 'portable', version, url: DOWNLOAD_PAGE };
			return;
		}
		Logger.info(`Launcher ${version} will take the place of ${running} once this one has ended`);
		app.quit();
	}

	openDownload() {
		if (this.status.state === 'portable') shell.openExternal(this.status.url);
	}
}

const SelfUpdate = new SelfUpdateClass();
export default SelfUpdate;
