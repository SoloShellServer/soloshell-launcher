import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

import fs from 'fs-extra';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';

/**
 * The git work of the Addons tab, in a worker thread: unpacking a repository is CPU work that
 * would otherwise freeze the window. The main side is modules/gitTasks.ts.
 */
export type GitTask =
	/** a fresh copy; whatever was in the folder before is removed first */
	| { kind: 'clone'; dir: string; url: string; ref?: string }
	/**
	 * the remote branch's newest commit into the folder. Only called for an addon that is purely
	 * behind its remote (modules/addons.ts): nothing of its own is lost.
	 */
	| { kind: 'pull'; dir: string; remote: string; branch: string };

export type GitProgress = { phase: string; loaded: number; total?: number };

export type GitWorkerMessage =
	| ({ kind: 'progress' } & GitProgress)
	| { kind: 'done' }
	| { kind: 'failed'; message: string };

const task = workerData as GitTask;
const tell = (message: GitWorkerMessage) => parentPort?.postMessage(message);
const onProgress = ({ phase, loaded, total }: GitProgress) =>
	tell({ kind: 'progress', phase, loaded, total });

const clone = async (t: Extract<GitTask, { kind: 'clone' }>) => {
	await fs.remove(t.dir);
	await git.clone({
		fs,
		http,
		dir: t.dir,
		url: t.url,
		ref: t.ref,
		singleBranch: true,
		onProgress
	});
};

const pull = async ({ dir, remote, branch }: Extract<GitTask, { kind: 'pull' }>) => {
	await git.fetch({ fs, http, dir, remote, ref: branch, singleBranch: true, onProgress });
	const newest = await git.resolveRef({ fs, dir, ref: `refs/remotes/${remote}/${branch}` });
	// a fast-forward: the local branch moves to the remote's commit, and the work tree follows,
	// over files our own patch had changed (addonPatch.ts writes them again afterwards)
	await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: newest, force: true });
	await git.checkout({ fs, dir, ref: branch, force: true, onProgress });
	// whatever the new commit does not have goes, so the folder is exactly that commit
	const leftovers = (await git.statusMatrix({ fs, dir })).filter(([, inHead]) => inHead === 0);
	for (const [file] of leftovers) await fs.remove(path.join(dir, file));
};

(task.kind === 'clone' ? clone(task) : pull(task)).then(
	() => tell({ kind: 'done' }),
	(e: unknown) => tell({ kind: 'failed', message: e instanceof Error ? e.message : String(e) })
);
