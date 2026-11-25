import { useEffect, useRef, useState } from 'react';
import {
	AlertOctagon,
	AlertTriangle,
	Check,
	Download,
	ExternalLink,
	Info,
	Trash2,
	X
} from 'lucide-react';
import cls from 'classnames';

import { type AddonData } from '~main/types';
import { api } from '~renderer/api';
import DialogClose from '~renderer/ui/DialogClose';
import Spinner from '~renderer/ui/Spinner';
import WowText from '~renderer/ui/WowText';

import { type Requirement, type Warning } from './AddonListItem';
import {
	AddonTile,
	StatusPill,
	addonTitle,
	formatSize,
	gameLabel,
	plainText,
	sourceLabel,
	statusInfo
} from './addonUi';

type Props = AddonData & {
	onClose: () => void;
	warnings: Warning[];
	requirements: Requirement[];
};

/** An addon's details: what it is, where it comes from, what it needs; remove, install, update. */
const AddonDetail = ({ onClose, warnings, requirements, ...addon }: Props) => {
	const openLink = api.app.openLink.useMutation();
	const update = api.addons.update.useMutation();
	const remove = api.addons.remove.useMutation();
	// removing deletes the folder: the first click only asks, and the question goes when the
	// dialog closes (X, Escape or a click outside it)
	const [asking, setAsking] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const dialog = root.current?.closest('dialog');
		const forget = () => setAsking(false);
		dialog?.addEventListener('close', forget);
		return () => dialog?.removeEventListener('close', forget);
	}, []);
	const get = (folder: string) => update.mutate({ folders: [folder] });

	const status = statusInfo(addon);
	const byline = [
		addon.toc?.Version && `Version ${addon.toc.Version}`,
		addon.toc?.Author && `by ${plainText(addon.toc.Author)}`
	]
		.filter(Boolean)
		.join(' · ');
	const removable = !['available', 'bundled', 'downloading'].includes(
		addon.status
	);
	// what an install brings along (Addons.update installs required ones first)
	const alongside =
		addon.status === 'available'
			? requirements.filter(r => !r.optional && r.status === 'available').map(r => r.name)
			: [];

	return (
		// Title and buttons stay put, the part between scrolls: a classic addon
		// with a warning and six dependencies is taller than the 600 px window.
		<div
			ref={root}
			className="ss-dialog max-h-[calc(100vh-32px)] !w-[480px] !gap-3 !p-4"
		>
			<DialogClose onClose={onClose} />

			<div className="flex items-center gap-3 pr-5">
				<AddonTile addon={addon} size={48} />
				<div className="min-w-0">
					<WowText className="h3 break-words !text-[22px] !leading-[28px]">
						{addonTitle(addon)}
					</WowText>
					{byline && <p className="s1 text-muted">{byline}</p>}
				</div>
			</div>

			<div className="-mx-4 flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
				{addon.status !== 'available' && (
					<div className="flex flex-wrap items-center gap-2">
						<StatusPill addon={addon} />
					</div>
				)}

				{addon.toc?.Notes && (
					<p className="text-[15px] leading-[22px] text-ink">
						{plainText(addon.toc.Notes)}
					</p>
				)}

				{addon.error && (
					<div className="ss-callout is-rage">
						<AlertOctagon size={16} />
						<p>{addon.error}</p>
					</div>
				)}
				{warnings.map(w => (
					<div key={w.short} className="ss-callout is-progress">
						<AlertTriangle size={16} />
						<p>{w.full}</p>
					</div>
				))}
				{status?.hint && (
					<div className="ss-callout">
						<Info size={16} />
						<p>{status.hint}</p>
					</div>
				)}
				{alongside.length > 0 && (
					<div className="ss-callout is-accent">
						<Download size={16} />
						<p>
							Installing it also installs {alongside.join(', ')}, which it
							needs.
						</p>
					</div>
				)}

				<dl className="ss-facts">
					<dt>Folder</dt>
					<dd className="font-mono !text-[13px] text-muted">
						Interface\AddOns\{addon.folder}
					</dd>
					{(addon.git || addon.sourceUrl) && (
						<>
							<dt>Source</dt>
							<dd>
								<button
									type="button"
									className="inline-flex cursor-pointer items-center gap-1 text-left text-link hover:underline [&_*]:cursor-pointer"
									onClick={() =>
										openLink.mutateAsync(
											addon.sourceUrl ?? addon.git!.replace(/\.git$/, '')
										)
									}
								>
									{addon.source === 'server'
										? 'Classic 1.12 collection (2019)'
										: sourceLabel(addon.git)}
									<ExternalLink size={13} className="flex-none text-link" />
								</button>
							</dd>
						</>
					)}
					{addon.source === 'server' && addon.size !== undefined && (
						<>
							<dt>Size</dt>
							<dd className="text-muted">
								{formatSize(addon.size)} · {addon.files} files
							</dd>
						</>
					)}
					{addon.branch && (
						<>
							<dt>Branch</dt>
							<dd className="font-mono !text-[13px] text-muted">
								{addon.branch}
							</dd>
						</>
					)}
					{addon.toc?.Interface && (
						<>
							<dt>Game</dt>
							<dd className="text-muted">
								{addon.toc.Interface === '11200'
									? '1.12 (matches this client)'
									: gameLabel(addon.toc.Interface)}
							</dd>
						</>
					)}
				</dl>

				{requirements.length > 0 && (
					<div className="flex flex-col gap-2">
						<h4>Needs</h4>
						<ul className="flex flex-wrap gap-2">
							{requirements.map(({ name, optional, status: s }) => (
								<li
									key={name}
									className={cls(
										'flex items-center gap-1 rounded-full border px-3 py-[3px] text-[13px] leading-[18px]',
										s === 'installed'
											? 'border-line text-ink'
											: optional
											? 'border-line text-muted'
											: 'border-progress/50 text-progress'
									)}
								>
									{s === 'installed' ? (
										<Check size={14} className="text-live" />
									) : s === 'available' ? (
										<Download size={14} className="text-inherit" />
									) : s === 'missing' ? (
										<X size={14} className="text-inherit" />
									) : (
										<Spinner size={14} />
									)}
									<span className="text-inherit [font-size:inherit]">
										{name}
										{optional ? ' (optional)' : ''}
									</span>
									{s === 'available' && (
										<button
											type="button"
											className="ml-1 cursor-pointer text-[13px] font-semibold leading-[18px] text-accent hover:underline [&_*]:cursor-pointer"
											onClick={() => get(name)}
										>
											install
										</button>
									)}
								</li>
							))}
						</ul>
					</div>
				)}
			</div>

			<div className="-mx-4 -mb-4 mt-1 flex flex-none items-center justify-between gap-2 border-t border-line px-4 py-3">
				{removable ? (
					asking ? (
						<div className="flex items-center gap-2">
							<button
								type="button"
								className="ss-btn ss-btn-danger-solid"
								disabled={remove.isLoading}
								onClick={async () => {
									await remove.mutateAsync({ folders: [addon.folder] });
									onClose();
								}}
							>
								<Trash2 size={15} />
								Delete the folder
							</button>
							<button
								type="button"
								className="ss-btn ss-btn-quiet"
								onClick={() => setAsking(false)}
							>
								Keep it
							</button>
						</div>
					) : (
						<button
							type="button"
							className="ss-btn ss-btn-danger"
							onClick={() => setAsking(true)}
						>
							<Trash2 size={15} />
							Remove
						</button>
					)
				) : (
					<span />
				)}
				{addon.status === 'outOfDate' || addon.status === 'available' ? (
					<button
						type="button"
						className="ss-btn ss-btn-primary"
						onClick={() => {
							get(addon.folder);
							onClose();
						}}
					>
						{addon.status === 'available' ? 'Install' : 'Update'}
					</button>
				) : (
					<button type="button" className="ss-btn ss-btn-ghost" onClick={onClose}>
						Close
					</button>
				)}
			</div>
		</div>
	);
};
export default AddonDetail;
