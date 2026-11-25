import type { BrowserWindow } from 'electron';

/**
 * The launcher's one window, for the modules that act on it from outside the page: the taskbar
 * progress of an update, hiding the window while the game is running, the folder picker. index.ts sets
 * it; null before it exists and after it closed.
 */
let launcher: BrowserWindow | null = null;

export const setLauncherWindow = (window: BrowserWindow | null) => {
	launcher = window;
};

export const launcherWindow = () =>
	launcher && !launcher.isDestroyed() ? launcher : null;
