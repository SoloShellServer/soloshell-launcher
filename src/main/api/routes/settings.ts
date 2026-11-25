import path from 'node:path';

import { z } from 'zod';

import { PreferencesSchema } from '~common/schemas';
import Preferences from '~main/modules/preferences';

import { procedure, router } from '../base';

/**
 * A game folder the window may set: a full path, and not the root of a drive. The launcher writes
 * the client into it, and Clean re-install empties it (that one also wants the game's own WoW.exe
 * in it, modules/updater.ts).
 */
const isGameFolderPath = (dir: string) => {
	if (!path.isAbsolute(dir)) return false;
	const full = path.resolve(dir);
	return full !== path.parse(full).root;
};

/** The launcher's settings (modules/preferences.ts). */
export const settingsRoutes = router({
	read: procedure.output(PreferencesSchema).query(() => Preferences.data),
	change: procedure
		.input(
			PreferencesSchema.partial().refine(
				input => input.clientDir === undefined || isGameFolderPath(input.clientDir),
				'Choose a folder with its full path, not a whole drive.'
			)
		)
		.mutation(({ input }) => Preferences.update(input)),
	/** whether a folder holds a game (a WoW.exe) */
	isGameFolder: procedure
		.input(z.string().optional())
		.query(({ input }) => Preferences.hasClient(input))
});
