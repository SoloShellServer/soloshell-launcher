import { app, dialog, shell } from 'electron';
import { z } from 'zod';

import Preferences from '~main/modules/preferences';
import { launcherWindow } from '~main/window';

import { procedure, router } from '../base';

/**
 * Only web pages: news bodies come from the server, and openExternal would also start file://
 * paths and other programs' protocol handlers.
 */
const webLink = z
	.string()
	.url()
	.refine(url => /^https?:\/\//i.test(url), 'Only http(s) links');

/** The window itself: its buttons, links, and the folder picker. */
export const appRoutes = router({
	/** the running launcher's version, in the top bar */
	version: procedure.query(() => app.getVersion()),
	close: procedure.mutation(() => launcherWindow()?.close()),
	minimize: procedure.mutation(() => launcherWindow()?.minimize()),
	openLink: procedure.input(webLink).mutation(({ input }) => shell.openExternal(input)),
	/** A folder chosen in Windows' own dialog; null when the dialog was cancelled. */
	chooseFolder: procedure
		.input(z.object({ title: z.string().max(120).optional() }))
		.mutation(async ({ input }) => {
			const window = launcherWindow();
			// opens at the current game folder, else at home (Electron 43+ would open Downloads)
			const options: Electron.OpenDialogOptions = {
				title: input.title,
				defaultPath: Preferences.data.clientDir ?? app.getPath('home'),
				properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
			};
			const picked = window
				? await dialog.showOpenDialog(window, options)
				: await dialog.showOpenDialog(options);
			return picked.canceled || !picked.filePaths[0] ? null : picked.filePaths[0];
		})
});
