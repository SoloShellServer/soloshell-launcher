import { router } from './base';
import { accountRouter } from './routes/account';
import { addonRoutes } from './routes/addons';
import { appRoutes } from './routes/app';
import { gameRoutes } from './routes/game';
import { gameSettingsRoutes } from './routes/gameSettings';
import { newsRouter } from './routes/news';
import { packsRouter } from './routes/packs';
import { selfUpdateRouter } from './routes/selfUpdate';
import { settingsRoutes } from './routes/settings';
import { updaterRoutes } from './routes/updater';

/** Everything the window may ask of the main process. */
export const appRouter = router({
	account: accountRouter,
	addons: addonRoutes,
	app: appRoutes,
	game: gameRoutes,
	gameSettings: gameSettingsRoutes,
	news: newsRouter,
	packs: packsRouter,
	selfUpdate: selfUpdateRouter,
	settings: settingsRoutes,
	updater: updaterRoutes
});

export type AppRouter = typeof appRouter;
