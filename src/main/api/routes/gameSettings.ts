import { readClientVersion } from '~main/modules/clientVersion';
import { patchConfig } from '~main/modules/configWtf';
import { patchExecutable } from '~main/modules/exePatches';
import Packs from '~main/modules/packs';
import Preferences from '~main/modules/preferences';

import { procedure, router } from '../base';

/** The Game settings tab's Apply: WoW.exe and Config.wtf get the saved settings. */
export const gameSettingsRoutes = router({
	apply: procedure.mutation(async () => {
		// the HD pack, its Ultra textures and DXVK decide how far the render distance may go
		const state = Packs.farClipState();
		const exe = await patchExecutable(state);
		await patchConfig(undefined, state);
		Preferences.update({ version: await readClientVersion(Preferences.data.clientDir) });
		return { exe };
	})
});
