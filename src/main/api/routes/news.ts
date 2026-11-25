import fetch from 'node-fetch';
import Logger from 'electron-log/main';

import { procedure, router } from '../base';
import { SERVER } from '~main/server';

/** One post of website/server/launcher/news.ts; body is markdown. */
export type NewsPost = { id: string; title: string; date: string; body: string };

export const newsRouter = router({
	list: procedure.query(async () => {
		try {
			// node-fetch 2 waits for ever on a server that goes silent, unless it
			// has a `timeout` (the response, and then reading it): the tab
			// stayed on "Loading news..." instead of "Try again"
			const r = await fetch(`${SERVER}/news.json`, { timeout: 15_000 });
			if (!r.ok) throw Error(`HTTP ${r.status} for news.json`);
			return (await r.json()) as NewsPost[];
		} catch (e) {
			Logger.error('Failed to load news', e);
			throw Error('Could not load news');
		}
	})
});
