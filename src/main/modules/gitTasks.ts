import startGitWorker from '~main/workers/gitWorker?nodeWorker';
import type { GitProgress, GitTask, GitWorkerMessage } from '~main/workers/gitWorker';

export type { GitProgress, GitTask };

/** The steps isomorphic-git reports, in their order, for "step 3 of 6" in the Addons tab. */
const PHASES = [
	'Counting objects',
	'Compressing objects',
	'Receiving objects',
	'Resolving deltas',
	'Analyzing workdir',
	'Updating workdir'
];

/** "42% · Receiving objects (3/6)", the line the Addons tab shows while a task is running. */
export const describeProgress = ({ phase, loaded, total }: GitProgress) => {
	const percent = total ? Math.min(100, Math.round((100 * loaded) / total)) : undefined;
	const step = PHASES.indexOf(phase) + 1;
	return [
		percent === undefined ? undefined : `${percent}%`,
		step ? `${phase} (${step}/${PHASES.length})` : phase
	]
		.filter(Boolean)
		.join(' · ');
};

/** Runs a clone or an update in a worker thread (workers/gitWorker.ts) and waits for its end. */
export const runGitTask = (task: GitTask, onProgress?: (p: GitProgress) => void) =>
	new Promise<void>((resolve, reject) => {
		let settled = false;
		const settle = (error?: Error) => {
			if (settled) return;
			settled = true;
			if (error) reject(error);
			else resolve();
		};
		const worker = startGitWorker({ workerData: task });
		worker.on('message', (m: GitWorkerMessage) => {
			if (m.kind === 'progress') onProgress?.(m);
			else settle(m.kind === 'done' ? undefined : Error(m.message));
		});
		worker.on('error', e => settle(e));
		worker.on('exit', code =>
			settle(code === 0 ? undefined : Error(`The git task ended with code ${code}`))
		);
	});
