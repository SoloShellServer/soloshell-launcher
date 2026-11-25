import { z } from 'zod';

import Packs from '~main/modules/packs';

import { procedure, router } from '../base';

const id = z.string().regex(/^[a-z0-9-]{1,32}$/);

export const packsRouter = router({
	observe: procedure.subscription(() => Packs.observe()),
	refresh: procedure.mutation(() => Packs.refresh()),
	set: procedure
		.input(z.object({ id, on: z.boolean() }))
		.mutation(({ input }) => Packs.set(input.id, input.on)),
	setModule: procedure
		.input(z.object({ id, module: id, value: id }))
		.mutation(({ input }) => Packs.setModule(input.id, input.module, input.value)),
	fetchRest: procedure
		.input(id)
		.mutation(({ input }) => Packs.fetchRest(input)),
	setMod: procedure
		.input(z.object({ id: z.literal('dxvk'), on: z.boolean() }))
		.mutation(({ input }) => Packs.setMod(input.id, input.on)),
	setModVersion: procedure
		.input(
			z.object({ id: z.literal('dxvk'), version: z.string().regex(/^[0-9.]{1,12}$/) })
		)
		.mutation(({ input }) => Packs.setModVersion(input.id, input.version)),
	setGfx: procedure
		.input(z.object({ on: z.boolean(), replace: z.boolean().optional() }))
		.mutation(({ input }) => Packs.setGfx(input.on, input.replace)),
	pause: procedure.input(id).mutation(({ input }) => Packs.pause(input)),
	remove: procedure.input(id).mutation(({ input }) => Packs.remove(input))
});
