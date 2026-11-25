import { Download } from 'lucide-react';
import { type ReactNode } from 'react';

import { type AddonData } from '~main/types';
import { api } from '~renderer/api';
import ModalTrigger from '~renderer/ui/ModalTrigger';
import Spinner from '~renderer/ui/Spinner';
import WowText from '~renderer/ui/WowText';

import AddonDetail from './AddonDetail';
import {
	AddonTile,
	StatusPill,
	addonTitle,
	interfaceWarning,
	plainText,
	progressPercent,
	sourceLabel
} from './addonUi';

/** What the tab knows of each folder name: 'installed', 'available', or a progress text. */
export type Presence = Record<string, string>;

/** One library a .toc names, and its status. */
export type Requirement = { name: string; optional: boolean; status: string };

export type Warning = { full: ReactNode; short: string };

/** "## OptionalDeps:" with nothing after it and names split by spaces are both in the wild. */
const names = (list?: string) => (list ?? '').split(/[,\s]+/).filter(Boolean);

/** WoW ignores the case of folder names; Blizzard_* addons come with the client. */
const presenceOf = (name: string, presence: Presence) => {
	if (/^blizzard_/i.test(name)) return 'installed';
	if (Object.hasOwn(presence, name)) return presence[name];
	const lower = name.toLowerCase();
	return Object.entries(presence).find(([folder]) => folder.toLowerCase() === lower)?.[1] ?? 'missing';
};

type Props = AddonData & { presence: Presence };

/** A row of the Addons tab: tile, title, note, and the next step; the row opens the details. */
const AddonListItem = ({ presence, ...addon }: Props) => {
	const update = api.addons.update.useMutation();
	const get = () => update.mutate({ folders: [addon.folder] });

	const requirements: Requirement[] = [
		...names(addon.toc?.Dependencies).map(name => ({ name, optional: false })),
		...names(addon.toc?.OptionalDeps).map(name => ({ name, optional: true }))
	].map(r => ({ ...r, status: presenceOf(r.name, presence) }));

	// installing brings the catalog's libraries along, so an offer only warns about the ones no
	// catalog has; an installed addon about every required one that is not installed
	const offered = addon.status === 'available';
	const lacking = requirements.filter(
		r => !r.optional && (offered ? r.status === 'missing' : r.status !== 'installed')
	);
	const warnings: Warning[] = [];
	const version = interfaceWarning(addon.toc?.Interface);
	if (version) warnings.push(version);
	if (lacking.length)
		warnings.push({
			full: `Needs ${lacking.map(r => r.name).join(', ')}, which ${lacking.length > 1 ? 'are' : 'is'} ${
				offered ? 'not in any catalog: install it by hand' : 'not installed'
			}.`,
			short: `Needs ${lacking[0].name}${lacking.length > 1 ? ` +${lacking.length - 1}` : ''}`
		});

	// without notes the second line names the source, not the title again
	const note =
		plainText(addon.toc?.Notes) ||
		sourceLabel(addon.git) ||
		(addon.source === 'server' ? 'From the classic 1.12 collection' : addon.folder);

	// only the next step in the row; the source and the removal live in the details
	let action: ReactNode;
	if (addon.status === 'fetching') action = <Spinner size={16} className="text-faint" />;
	else if (addon.status === 'downloading')
		action = (
			<div className="flex w-[112px] flex-col items-end gap-1">
				<div className="h-[4px] w-full overflow-hidden rounded-full bg-line">
					<div
						className="h-full rounded-full bg-accent transition-[width]"
						style={{ width: `${progressPercent(addon.progress)}%` }}
					/>
				</div>
				<p className="font-mono text-[11px] leading-[14px] text-faint">{addon.progress ?? 'Starting'}</p>
			</div>
		);
	else if (addon.status === 'outOfDate')
		action = (
			<button type="button" className="ss-btn ss-btn-primary" onClick={get}>
				Update
			</button>
		);
	else if (offered)
		action = (
			<button type="button" className="ss-btn ss-btn-ghost" onClick={get}>
				<Download size={15} />
				Install
			</button>
		);
	else action = <StatusPill addon={addon} />;
	const ownClicks = addon.status === 'outOfDate' || offered;

	return (
		<ModalTrigger
			closeOnBackdrop
			lazy
			content={close => (
				<AddonDetail onClose={close} warnings={warnings} requirements={requirements} {...addon} />
			)}
		>
			{open => (
				<div
					role="button"
					tabIndex={0}
					className="ss-row"
					onClick={open}
					onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && open()}
				>
					<AddonTile addon={addon} />
					<div className="min-w-0">
						<div className="flex min-w-0 items-center gap-2">
							<WowText className="ss-row-title">{addonTitle(addon)}</WowText>
							{warnings.map(w => (
								<span key={w.short} className="ss-pill is-progress is-plain">
									{w.short}
								</span>
							))}
						</div>
						<p className="ss-row-note">{addon.status === 'invalid' ? addon.error : note}</p>
					</div>
					{/* the buttons act on their own; they do not open the details */}
					<div
						className="flex items-center"
						onClick={ownClicks ? e => e.stopPropagation() : undefined}
						onKeyDown={ownClicks ? e => e.stopPropagation() : undefined}
						role="presentation"
					>
						{action}
					</div>
				</div>
			)}
		</ModalTrigger>
	);
};

export default AddonListItem;
