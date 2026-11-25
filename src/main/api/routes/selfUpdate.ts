import SelfUpdate from '~main/modules/selfUpdate';

import { procedure, router } from '../base';

export const selfUpdateRouter = router({
	observe: procedure.subscription(() => SelfUpdate.observe()),
	install: procedure.mutation(() => SelfUpdate.install()),
	openDownload: procedure.mutation(() => SelfUpdate.openDownload())
});
