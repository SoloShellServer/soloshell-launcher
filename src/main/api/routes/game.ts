import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

import Account from '~main/modules/account';
import { patchConfig } from '~main/modules/configWtf';
import { alignFarClipLimit } from '~main/modules/exePatches';
import { isGameRunning } from '~main/modules/gameProcess';
import Packs from '~main/modules/packs';
import Preferences from '~main/modules/preferences';
import Updater from '~main/modules/updater';
import { launcherWindow } from '~main/window';

import { procedure, router } from '../base';

/**
 * "Reopen launcher on game close": the games this launcher started. The window comes back when
 * the last of THEM ends - a game started elsewhere may end without the launcher showing, and it
 * does not jump up over one of its own games still being played.
 */
const startedGames = new Set<ChildProcess>();

const watch = (game: ChildProcess) => {
	startedGames.add(game);
	let ended = false;
	const end = (how: string) => {
		if (ended) return;
		ended = true;
		startedGames.delete(game);
		const others = startedGames.size;
		Logger.log(
			`WoW ${how} (pid ${game.pid ?? '?'})${others ? `, ${others} more started by the launcher are still running` : ''}`
		);
		if (others) return;
		launcherWindow()?.show();
		// the comparison that waited for the game
		if (Updater.status.state === 'gameRunning') void Updater.verify();
	};
	game.on('exit', () => end('ended'));
	// a start that failed sends no exit, and the window would stay hidden for good
	game.on('error', e => end(`could not be started: ${e.message}`));
};

/** Play. */
export const gameRoutes = router({
	start: procedure.mutation(async () => {
		const { cleanWdb, reopenLauncher, clientDir } = Preferences.data;
		if (!clientDir) return false;
		const exe = path.join(clientDir, 'WoW.exe');

		// A game of this folder may already be running: Play then starts another window beside it.
		// That game holds the folder's files, so nothing in it changes now - no update,
		// no Mods switch, no WoW.exe write, no WDB cleanup - and the new window gets no sign-in
		// ticket: a second login with the same account would throw the first one's character out.
		const alongside = await isGameRunning(exe);
		Logger.log(`Starting ${exe}${alongside ? ' beside the game that is already running' : ''}...`);

		// an update published while the launcher was open: the panel offers it instead
		if (!alongside && !(await Updater.checkBeforeLaunch())) {
			Logger.log('Not starting: the client needs an update first');
			return false;
		}

		// From beforeLaunch() to afterLaunch() the Mods tab leaves WoW.exe and Config.wtf alone: a
		// switch ending at this moment would otherwise write them again, Config.wtf without the ticket.
		try {
			// the Mods tab's choice where that needs no download, and never an HD archive in Data
			// without its DLL (that client crashes right after the login); before the ticket, so a
			// refused start leaves none behind
			if (!(await Packs.beforeLaunch(alongside))) {
				Logger.error('Not starting: a pack is in the game folder without its DLL');
				return false;
			}

			// the render-distance limit follows the HD pack, its Ultra textures and DXVK, whose
			// switches were just applied (renderDistance.ts); it sits in WoW.exe, Config.wtf follows
			const state = Packs.farClipState();
			if (!alongside) {
				await alignFarClipLimit(state);
				if (cleanWdb) {
					Logger.log('Removing the WDB cache...');
					await fs.remove(path.join(clientDir, 'WDB'));
				}
			}

			// signed in: a one-time ticket, so the login screen logs in by itself
			// as late as possible, it lives 10 minutes
			const account = await Account.forPlay(!alongside);
			if (account?.ticket) Logger.log(`Auto-login ticket for ${account.name}`);
			await patchConfig(account, state);

			Logger.log('Starting WoW...');
			const game = spawn(exe, [], { cwd: clientDir, detached: !reopenLauncher });
			if (!reopenLauncher) {
				launcherWindow()?.close();
				return true;
			}
			launcherWindow()?.hide();
			watch(game);
			return true;
		} finally {
			// started, refused or failed: from the spawn on the game counts as running
			Packs.afterLaunch();
		}
	})
});
