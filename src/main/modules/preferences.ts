import path from 'node:path';

import { app } from 'electron';
import fs from 'fs-extra';
import Logger from 'electron-log/main';

import { PreferencesSchema } from '~common/schemas';

/**
 * Set by the portable exe (SoloLauncher.exe) to the folder it was started from: that folder is
 * the game folder, and the launcher's files live beside the game in its .launcher folder.
 */
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;

/**
 * The launcher's settings, read once at startup and written on every change. Installed, they
 * live in Electron's userData folder (%APPDATA%\SoloShell Launcher); portable, in
 * <game>\.launcher, where the updater's caches and the sign-in are kept as well.
 */
class Settings {
	readonly userDataDir = portableDir
		? path.join(portableDir, '.launcher')
		: app.getPath('userData');

	#data: PreferencesSchema = PreferencesSchema.parse({});
	/** writes go one after another, so an older state never lands last */
	#saved: Promise<void> = Promise.resolve();

	get #file() {
		return path.join(this.userDataDir, 'settings.json');
	}

	get data(): PreferencesSchema {
		return this.#data;
	}

	/** settings.json, or the defaults when there is none or it does not fit the schema. */
	async load() {
		// a portable launcher's first start: <game>\.launcher is not there yet, and every write
		// of the updater's caches would fail ("Failed to reach update server" for a server that
		// responds)
		await fs.ensureDir(this.userDataDir);
		const runtime = {
			isPortable: !!portableDir,
			...(portableDir ? { clientDir: portableDir } : {})
		};
		let stored: object = {};
		try {
			stored = await fs.readJSON(this.#file);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
				Logger.warn('settings.json could not be read, the defaults are used', e);
		}
		const parsed = PreferencesSchema.safeParse({ ...stored, ...runtime });
		if (!parsed.success)
			Logger.warn('settings.json does not fit the settings, the defaults are used', parsed.error);
		this.#data = parsed.success ? parsed.data : PreferencesSchema.parse(runtime);
		return this.#data;
	}

	/** Takes the given fields over and saves the file. */
	update(changes: Partial<PreferencesSchema>) {
		this.#data = { ...this.#data, ...changes };
		// isPortable is only true for this run; a portable launcher's folder is where it sits
		const { isPortable: _runtime, ...lasting } = this.#data;
		const { clientDir: _folder, ...portable } = lasting;
		const content = portableDir ? portable : lasting;
		this.#saved = this.#saved
			.then(() => fs.outputJSON(this.#file, content, { spaces: 2 }))
			.catch(e => Logger.error('Could not save settings.json', e));
		return this.#data;
	}

	/** A folder is a game folder when it has a WoW.exe. */
	async hasClient(dir?: string) {
		return !!dir && (await fs.pathExists(path.join(dir, 'WoW.exe')));
	}
}

const Preferences = new Settings();
export default Preferences;
