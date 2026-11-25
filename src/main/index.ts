import { createHash } from 'node:crypto';
import path from 'node:path';

import { BrowserWindow, Menu, app, shell } from 'electron';
import { createIPCHandler } from 'electron-trpc/main';
import Logger from 'electron-log/main';

import icon from '~build/icon.png?asset';

import { appRouter } from './api';
import Account from './modules/account';
import Addons from './modules/addons';
import { readClientVersion } from './modules/clientVersion';
import Packs from './modules/packs';
import Preferences from './modules/preferences';
import SelfUpdate from './modules/selfUpdate';
import Updater from './modules/updater';
import { setLauncherWindow } from './window';

Logger.initialize();
Logger.errorHandler.startCatching();
Logger.info(`SoloShell Launcher ${app.getVersion()} starting`);

/**
 * Windows takes a taskbar button's icon from the Start Menu shortcut with the same id, not from
 * the window; the portable exe therefore has an id of its own (with the installed launcher's id
 * it showed a blank icon wherever an installation had left its shortcut, 2026-10-05). Windows
 * also remembers, per id, the path of the exe that first used it and never updates that: a moved
 * or renamed portable exe took its icon from the old path, a blank page once that file was gone.
 * So a portable exe's id carries its path (until 1.2.8 every copy had the same id).
 */
const APP_ID = 'com.project-soloshell.launcher';
const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
const appId = portableExe
	? `${APP_ID}.portable.${createHash('sha1').update(portableExe.toLowerCase()).digest('hex').slice(0, 12)}`
	: APP_ID;

/** DevTools only in development and test builds, never in a package for players. */
const devTools = ['development', 'test'].includes(import.meta.env.MODE);

const feeds = [Updater, Addons, SelfUpdate, Account, Packs];

const isWebPage = (url: string) => /^https?:\/\//i.test(url);

const openWindow = () => {
	const saved = Preferences.data.rememberPosition ? Preferences.data.windowPosition : null;
	const window = new BrowserWindow({
		width: 800,
		height: 600,
		...(saved ?? {}),
		minWidth: 800,
		minHeight: 600,
		show: false,
		frame: false,
		// the top strip drags the window (app-region in index.css); a double click or a drag to the
		// screen's edge would otherwise maximize it
		maximizable: false,
		fullscreenable: false,
		icon,
		webPreferences: {
			preload: path.join(__dirname, '../preload/index.js'),
			contextIsolation: true,
			// Chromium's sandbox around the page: the preload (bundled) requires only electron, and the
			// page reaches the main process through tRPC alone
			sandbox: true,
			devTools
		}
	});
	setLauncherWindow(window);

	// Portable: the process runs from an unpacked copy in %TEMP% that is gone after the launcher
	// closes; the taskbar button and "Pin to taskbar" point at the exe the player started.
	if (portableExe)
		window.setAppDetails({
			appId,
			appIconPath: portableExe,
			appIconIndex: 0,
			relaunchCommand: `"${portableExe}"`,
			relaunchDisplayName: app.getName()
		});

	createIPCHandler({ router: appRouter, windows: [window] });

	window.once('ready-to-show', () => window.show());
	// a page that loads again subscribes anew; what the page before held is dropped
	window.webContents.on('did-start-loading', () => feeds.forEach(feed => feed.dropSubscribers()));

	// a dead renderer leaves only a white window: the log says why
	window.webContents.on('render-process-gone', (_event, details) =>
		Logger.error('Renderer process gone', details)
	);
	window.webContents.on('unresponsive', () => Logger.warn('Renderer unresponsive'));

	// the page never navigates away; web links open in the player's browser
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (isWebPage(url)) void shell.openExternal(url);
		return { action: 'deny' };
	});
	window.webContents.on('will-navigate', (event, url) => {
		if (url === window.webContents.getURL()) return;
		event.preventDefault();
		if (isWebPage(url)) void shell.openExternal(url);
	});
	if (devTools)
		window.webContents.on('before-input-event', (_event, input) => {
			if (input.type === 'keyDown' && input.key === 'F12') window.webContents.toggleDevTools();
		});

	window.on('close', () => {
		const [x = 0, y = 0] = window.getPosition();
		const [width = 800, height = 600] = window.getSize();
		Preferences.update({ windowPosition: { x, y, width, height } });
	});
	window.on('closed', () => setLauncherWindow(null));

	if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
		void window.loadURL(process.env.ELECTRON_RENDERER_URL);
	else void window.loadFile(path.join(__dirname, '../renderer/index.html'));
};

app.whenReady().then(async () => {
	// no menu, so no hidden accelerators either: a reload in the middle of an update, zoom keys
	Menu.setApplicationMenu(null);
	app.setAppUserModelId(appId);
	await Preferences.load();

	// Without a reachable update server the panel offers Play only for a known client version;
	// it is read from the exe here, not only by Apply in the Game settings tab.
	if (!Preferences.data.version)
		Preferences.update({ version: await readClientVersion(Preferences.data.clientDir) });

	void Addons.verify();
	void Updater.verify();
	// the stored sign-in for the auto-login, and whether the server offers it (safeStorage needs
	// the app to be ready, which it is here)
	Account.start();
	// the Mods tab: the server's list of packs and which of them are in the folder
	Packs.start();

	openWindow();
	// the launcher's own update (installed: automatic, portable: a notice); packaged builds only
	SelfUpdate.start();
});

app.on('window-all-closed', () => app.quit());
