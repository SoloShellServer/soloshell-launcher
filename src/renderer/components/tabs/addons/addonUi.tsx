import cls from 'classnames';

import { type AddonData } from '~main/types';
import badge from '~renderer/assets/soloshell-badge.webp';

/** Title and notes without WoW colour codes (|cffRRGGBB ... |r). */
export const plainText = (s?: string) =>
	(s ?? '').replace(/\|c[0-9a-f]{8}/gi, '').replace(/\|r/gi, '');

/** Without a usable Title WoW lists an addon under its folder name. */
export const addonTitle = (a: AddonData) =>
	plainText(a.toc?.Title).trim() ? a.toc!.Title : a.folder;

/** git URL as people read it: github.com/owner/repo */
export const sourceLabel = (git?: string) =>
	git?.replace(/^https?:\/\//, '').replace(/\.git$/, '');

/** 11200 -> "1.12", 11000 -> "1.10", 1800 -> "1.8", 30100 -> "3.1" */
const gameVersion = (n: number) =>
	n >= 20000
		? `${Math.floor(n / 10000)}.${Math.floor((n % 10000) / 100)}`
		: n >= 10000
		? `1.${Math.floor((n - 10000) / 100)}`
		: `1.${Math.floor((n - 1000) / 100)}`;

/**
 * What the .toc's Interface number means for this 1.12 client. Older 1.x
 * addons mostly work, but WoW skips them unless "Load out of date AddOns" is
 * ticked (the classic collection has ~300 of them).
 */
export const interfaceWarning = (iface?: string) => {
	const n = Number(iface);
	if (!iface || !n || n === 11200) return undefined;
	if ((n >= 10000 && n < 11200) || (n >= 1000 && n < 2000))
		return {
			short: 'Older 1.x',
			full: `Made for WoW ${gameVersion(
				n
			)} (interface ${iface}). WoW loads it only with “Load out of date AddOns” ticked in the AddOns list on the character screen.`
		};
	if (n >= 20000)
		return {
			short: 'Not for 1.12',
			full: `Made for WoW ${gameVersion(
				n
			)} (interface ${iface}), a later expansion: it will most likely not work in 1.12.`
		};
	return {
		short: 'Other version',
		full: `Made for interface ${iface}, not 1.12 (11200). It may not work.`
	};
};

/** "WoW 1.10 (interface 11000)" for the details */
export const gameLabel = (iface: string) => {
	const n = Number(iface);
	return n >= 1000
		? `WoW ${gameVersion(n)} (interface ${iface})`
		: `Interface ${iface}`;
};

/** Sort key: "- Ultimate UI -", "!AutoSave" and "* Item Link Recolor" by their first letter. */
export const sortKey = (a: AddonData) =>
	plainText(addonTitle(a))
		.replace(/^[^a-z0-9]+/i, '')
		.toLowerCase();

export const formatSize = (bytes: number) =>
	bytes >= 1048576
		? `${(bytes / 1048576).toFixed(1)} MB`
		: `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Percentage from the clone progress text ("45% (3/6)"). */
export const progressPercent = (progress?: string) =>
	Math.min(100, Math.max(0, Number(progress?.match(/^(\d+)%/)?.[1] ?? 0)));

/** 1.12 addons have no icon: the first letter stands in, the SS badge for
 * the ones that come with the client. */
export const AddonTile = ({
	addon,
	size = 36
}: {
	addon: AddonData;
	size?: number;
}) =>
	addon.status === 'bundled' ? (
		<img
			src={badge}
			alt=""
			width={size}
			height={size}
			className="flex-none object-contain"
		/>
	) : (
		<div
			className={cls('ss-tile', {
				'is-muted': addon.status === 'available',
				'is-rage': addon.status === 'invalid'
			})}
			style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
		>
			{plainText(addonTitle(addon))
				.match(/[a-z0-9]/i)?.[0]
				?.toUpperCase() ?? '?'}
		</div>
	);

const STATUS: Partial<
	Record<AddonData['status'], { label: string; tone: string; hint?: string }>
> = {
	upToDate: { label: 'Up to date', tone: 'is-live' },
	outOfDate: {
		label: 'Update',
		tone: 'is-accent',
		hint: 'A newer version is available.'
	},
	heldBack: {
		label: 'Held back',
		tone: 'is-progress',
		hint: 'A newer version is out, but our changes to this addon are not compatible with it yet. It keeps working as it is; the update will be offered again once our changes work with the new version.'
	},
	modified: {
		label: 'Local changes',
		tone: 'is-progress',
		hint: 'This folder has changes of its own (edits or commits the source does not have). The launcher does not update it: that would overwrite them.'
	},
	bundled: {
		label: 'Included',
		tone: 'is-accent',
		hint: 'Comes with SoloShell. The game update keeps it current, so it is not removed or updated here.'
	},
	unknown: {
		label: 'Manual',
		tone: '',
		hint: 'Installed by hand, not from git: the launcher cannot check it for updates.'
	},
	invalid: { label: 'Broken', tone: 'is-rage' }
};

export const statusInfo = (a: AddonData) => STATUS[a.status];

export const StatusPill = ({ addon }: { addon: AddonData }) => {
	const s = statusInfo(addon);
	return s ? <span className={cls('ss-pill', s.tone)}>{s.label}</span> : null;
};
