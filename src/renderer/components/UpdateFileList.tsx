import { type ReactNode } from 'react';
import cls from 'classnames';
import { Check, ChevronDown } from 'lucide-react';

import { formatBytes } from '~common/format';
import { type UpdaterStatus } from '~main/types';

import Spinner from '~renderer/ui/Spinner';

const CHANGE = {
	new: ['New', 'text-live'],
	changed: ['Changed', 'text-accent'],
	removed: ['Removed', 'text-progress']
} as const;

type Props = Pick<UpdaterStatus, 'files' | 'current' | 'done'>;

const LIST_ID = 'update-files';

/**
 * The summary line of an update ("3 files · total download size ..."), which
 * opens and closes the file list below it.
 */
export const FilesToggle = ({
	open,
	onToggle,
	children
}: {
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) => (
	<button
		type="button"
		className="ss-disclosure"
		aria-expanded={open}
		aria-controls={LIST_ID}
		title={open ? 'Hide the files' : 'Show the files'}
		onClick={onToggle}
	>
		<span>{children}</span>
		<ChevronDown size={14} />
	</button>
);

/**
 * The files a client update brings (main/modules/updater.ts), one row each:
 * what happens to it and its size. While the update runs, the file in
 * progress spins and finished ones are ticked off.
 */
const UpdateFileList = ({ files, current, done }: Props) => {
	if (!files?.length) return null;
	const finished = new Set(done);

	return (
		<ul
			id={LIST_ID}
			className="max-h-[128px] overflow-y-auto rounded-[10px] border border-line bg-bgDeep/70 py-1">
			{files.map(f => {
				const isDone = finished.has(f.path);
				const isCurrent = !isDone && f.path === current;
				const [label, color] = CHANGE[f.change];
				return (
					<li
						key={f.path}
						className="grid grid-cols-[14px_64px_minmax(0,1fr)_auto] items-center gap-2 px-2"
					>
						<span className="flex">
							{isCurrent ? (
								<Spinner size={14} className="text-accent" />
							) : (
								isDone && <Check size={14} className="text-live" />
							)}
						</span>
						<span
							className={cls(
								'font-mono text-[11px] uppercase leading-[20px] tracking-[0.1em]',
								color
							)}
						>
							{label}
						</span>
						<span
							title={f.path}
							className={cls('s1 truncate', {
								'text-faint': isDone,
								'text-ink': isCurrent,
								'text-muted': !isDone && !isCurrent
							})}
						>
							{f.path}
						</span>
						<span className="s1 text-right tabular-nums text-faint">
							{f.change !== 'removed' && formatBytes(f.size)}
						</span>
					</li>
				);
			})}
		</ul>
	);
};

export const countFiles = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

export default UpdateFileList;
