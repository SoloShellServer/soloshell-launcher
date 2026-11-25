import { z } from 'zod';

import Packs from '~main/modules/packs';
import Updater from '~main/modules/updater';

import { procedure, router } from '../base';

/** The game files (modules/updater.ts). */
export const updaterRoutes = router({
	observe: procedure.subscription(() => Updater.observe()),
	verify: procedure.mutation(() => Updater.verify()),
	update: procedure
		.input(z.object({ clean: z.boolean().optional() }).optional())
		.mutation(async ({ input }) => {
			// a clean re-install: a fetched pack moves into its store first, which the cleaning
			// leaves alone
			if (input?.clean) await Packs.beforeClean();
			return Updater.update(!!input?.clean);
		})
});
