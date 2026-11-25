import { z } from 'zod';

import Account from '~main/modules/account';

import { procedure, router } from '../base';

// Signing in for the auto-login (main/modules/account.ts). The core allows 16 characters for
// both the name and the password.
export const accountRouter = router({
	observe: procedure.subscription(() => Account.observe()),
	signIn: procedure
		.input(
			z.object({
				username: z.string().trim().min(1).max(16),
				password: z.string().min(1).max(16)
			})
		)
		.mutation(({ input }) => Account.signIn(input.username, input.password)),
	signInCode: procedure
		.input(z.string().regex(/^\d{6}$/))
		.mutation(({ input }) => Account.signInCode(input)),
	signOut: procedure.mutation(() => Account.signOut())
});
