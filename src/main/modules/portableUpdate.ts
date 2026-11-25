import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';

import fs from 'fs-extra';

import type { FetchLike } from './packsCore';
import { isPlainName } from './safePath';
import { UnsignedError, fetchSigned } from './signature';
import { fetchToFile } from './updaterCore';

/*
 * The portable launcher's own update, the part without Electron (selfUpdate.ts wires it up). The
 * installer's update is electron-updater's (selfUpdateCheck.ts); a portable exe cannot be replaced
 * by it, so the launcher does it itself:
 *   1. portable.json from the update feed, used only with its signature (portable.json.sig, made
 *      by scripts/publish-website.mjs on the build PC): version, file name, size, SHA-1, SHA-512
 *   2. the new exe into the launcher's own folder (.launcher\update), resumable, checked against the
 *      signed SHA-1 and SHA-512 - a file that is not exactly that one never stays
 *   3. on Restart: the launcher quits, and a small cmd.exe run it leaves behind (swapAfterExit) waits
 *      until the old exe is free, renames it to <name>.old, puts the new one in its place and
 *      starts it; the .old goes on the next launch
 */

export type PortableOffer = { version: string; name: string; size: number; sha1: string; sha512: string };

const VERSION = /^\d+(\.\d+){1,3}$/;
const SHA1 = /^[0-9a-f]{40}$/i;
const SHA512 = /^[A-Za-z0-9+/]{86}==$/;

/** The signed offer of the update feed; rejects with UnsignedError when it is not signed or not sound. */
export const fetchPortableOffer = async (get: FetchLike, server: string): Promise<PortableOffer> => {
	const raw = await fetchSigned(get, `${server}/update/portable.json`);
	let o: Partial<PortableOffer>;
	try {
		o = JSON.parse(raw.toString('utf8'));
	} catch {
		throw new UnsignedError('portable.json is not JSON');
	}
	if (
		typeof o.version !== 'string' ||
		!VERSION.test(o.version) ||
		!isPlainName(o.name) ||
		!/\.exe$/i.test(o.name) ||
		!Number.isSafeInteger(o.size) ||
		(o.size as number) < 1 ||
		typeof o.sha1 !== 'string' ||
		!SHA1.test(o.sha1) ||
		typeof o.sha512 !== 'string' ||
		!SHA512.test(o.sha512)
	)
		throw new UnsignedError('portable.json names no usable version, file and checksums');
	return o as PortableOffer;
};

const sha512Of = async (file: string) => {
	const hash = crypto.createHash('sha512');
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
	return hash.digest('base64');
};

/**
 * The offered exe as <dir>\SoloLauncher-<version>.exe, exactly the signed one (SHA-1 while it
 * arrives, SHA-512 once it is there). A download that broke off goes on where it stopped.
 */
export const downloadPortable = async (
	get: FetchLike,
	server: string,
	offer: PortableOffer,
	dir: string,
	onBytes?: (n: number) => void
) => {
	const file = path.join(dir, `SoloLauncher-${offer.version}.exe`);
	if (!(await fs.pathExists(file)) || (await sha512Of(file)) !== offer.sha512)
		await fetchToFile(get, `${server}/update/${encodeURIComponent(offer.name)}`, file, { hash: offer.sha1, size: offer.size }, onBytes);
	if ((await sha512Of(file)) !== offer.sha512) {
		await fs.remove(file);
		throw new UnsignedError('the downloaded launcher is not the one the signed portable.json names');
	}
	return file;
};

/**
 * Whether the launcher may write to the folder of its exe: the swap needs that. A file is made and
 * removed, because Windows' folder permissions say little before one tries.
 */
export const canWriteBeside = async (running: string) => {
	const probe = path.join(path.dirname(running), `.soloshell-write-test-${process.pid}`);
	try {
		await fs.writeFile(probe, '');
		await fs.remove(probe);
		return true;
	} catch {
		return false;
	}
};

/**
 * The swap itself, as a small hidden cmd.exe run that outlives the launcher. The portable wrapper
 * keeps its exe open for as long as the launcher is running, so the exe cannot even be renamed before it
 * has ended (EBUSY; an exe that is only running, not open, could be). The run tries once a second
 * for up to two minutes to rename the old exe to <name>.old; the first time that works it moves
 * the new one into its place (or, if that fails, the old one back) and marks it done, the tries
 * left do nothing. Then, ONCE, it starts what is in place: the new launcher, or the old one again
 * if it never came free, so the player is never left without one.
 *  - The start sits outside the loop's parentheses: written after it without them, cmd.exe counts
 *    it as part of the loop body and started the old exe after every failed try (two launchers, 2026-11-21).
 *  - cmd.exe, because PowerShell started without a console (detached) ends without running anything.
 *  - The paths travel as environment variables, quoted, never inside the line itself.
 */
const T = '"%SOLOSHELL_SWAP_TARGET%"';
const OLD = '"%SOLOSHELL_SWAP_TARGET%.old"';
const NEW = '"%SOLOSHELL_SWAP_NEW%"';
export const SWAP_LINE =
	`set "SOLOSHELL_SWAP_DONE=" & (for /l %i in (1,1,120) do @if not defined SOLOSHELL_SWAP_DONE ` +
	`(move /y ${T} ${OLD} >nul 2>&1 && (set "SOLOSHELL_SWAP_DONE=1" & ` +
	`(move /y ${NEW} ${T} >nul 2>&1 || move /y ${OLD} ${T} >nul 2>&1)) || ping -n 2 127.0.0.1 >nul)) & ` +
	`start "" ${T}`;

/** Starts the swap run, detached: the launcher quits right after and the run puts the new exe in place. */
export const swapAfterExit = (running: string, downloaded: string) =>
	new Promise<void>((resolve, reject) => {
		const run = spawn('cmd.exe', ['/d', '/c', SWAP_LINE], {
			detached: true,
			stdio: 'ignore',
			windowsHide: true,
			// cmd.exe reads its line as it is; Node's quoting would break it
			windowsVerbatimArguments: true,
			cwd: path.dirname(running),
			env: { ...process.env, SOLOSHELL_SWAP_TARGET: running, SOLOSHELL_SWAP_NEW: downloaded }
		});
		run.once('error', reject);
		run.once('spawn', () => {
			run.unref();
			resolve();
		});
	});

/** What the last swap left: the previous exe, once it is no longer running. */
export const removeOldPortable = (running: string) => fs.remove(`${running}.old`).catch(() => undefined);
