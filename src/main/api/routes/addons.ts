import { z } from 'zod';

import { AddonDataSchema } from '~common/schemas';
import Addons from '~main/modules/addons';
import { isPlainName } from '~main/modules/safePath';

import { procedure, router } from '../base';

/**
 * A folder in Interface\AddOns, as the window names it: one plain name (safePath.ts). The main
 * process holds the window to it, so not even a window someone else controlled could reach
 * outside the AddOns folder; modules/addons.ts checks it once more.
 */
const folderName = z.string().refine(isPlainName, 'not a plain folder name');
const folders = z.array(folderName);

/** The Addons tab (modules/addons.ts). */
export const addonRoutes = router({
	observe: procedure.subscription(() => Addons.observe()),
	verify: procedure.mutation(() => {
		// responds at once; the tab follows the check through observe
		void Addons.verify();
	}),
	/** the given folders, or every addon with an update */
	update: procedure
		.input(z.object({ folders: folders.optional() }))
		.mutation(({ input }) => Addons.update(input.folders)),
	install: procedure
		.input(AddonDataSchema.refine(addon => isPlainName(addon.folder), 'not a plain folder name'))
		.mutation(({ input }) => Addons.install(input)),
	remove: procedure
		.input(z.object({ folders }))
		.mutation(({ input }) => Addons.remove(input.folders)),
	/** an address as the player types it; null while it is not a repository */
	checkGitUrl: procedure.input(z.string().max(500)).query(({ input }) => Addons.checkGitUrl(input))
});
