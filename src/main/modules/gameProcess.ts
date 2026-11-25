import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import fs from 'fs-extra';
import Logger from 'electron-log/main';

/**
 * Whether the game of one folder is running. Windows lets nobody open the image of a running exe for
 * writing, so opening WoW.exe with r+ and closing it again tells exactly and at once: EBUSY
 * means it is running, and a WoW started from another folder (a second install, a test copy) does not
 * count. Nothing is written.
 *
 * When the open fails for another reason (a read-only exe, missing rights), the process list
 * decides. It shows no paths for WoW.exe, so any process of that name counts.
 */
export const isGameRunning = async (exe: string): Promise<boolean> => {
	if (os.platform() !== 'win32') return false;
	let handle: number | undefined;
	try {
		handle = await fs.open(exe, 'r+');
		return false;
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === 'ENOENT') return false;
		if (code === 'EBUSY') return true;
		Logger.warn(
			`Could not open ${exe} to see whether it is running (${code}), asking the process list`
		);
		return processRuns(path.basename(exe));
	} finally {
		if (handle !== undefined) await fs.close(handle).catch(() => undefined);
	}
};

/**
 * tasklist filtered by image name, as CSV: a running one appears as "WoW.exe","1234",...; with
 * none running, Windows prints a line in its own language, so only the quoted name is looked for. When the
 * list cannot be read the answer is yes: a wrong no would let an update write into files the game
 * holds, a wrong yes costs a click.
 */
const processRuns = (image: string) =>
	new Promise<boolean>(resolve => {
		execFile(
			'tasklist',
			['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'],
			{ windowsHide: true },
			(error, stdout) => {
				if (error) {
					Logger.warn(`Could not list the processes named ${image}`, error);
					resolve(true);
					return;
				}
				resolve(stdout.toLowerCase().includes(`"${image.toLowerCase()}"`));
			}
		);
	});
