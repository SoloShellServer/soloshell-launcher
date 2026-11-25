import { Fragment, useState } from 'react';
import { AlertTriangle, Check, Download, Pause, Play, Trash2 } from 'lucide-react';

import {
	type GfxStatus,
	type ModStatus,
	type PackModuleStatus,
	type PackStatus,
	type PacksStatus
} from '~main/types';
import { api } from '~renderer/api';
import { formatSpeed } from '~common/format';
import useEdgeFade from '~renderer/hooks/useEdgeFade';

import Spinner from '~renderer/ui/Spinner';

// Mods: optional things the launcher puts into the one game folder and takes out again:
// the HD graphics pack and DXVK. A switch acts at once, there is no
// Apply: on fetches what is missing and switches on, off keeps the files. The pack comes in
// parts: all of it is always fetched, the boxes say which parts are in use.

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
// the size of a part: some are a few megabytes, one is a fifth of one
const partSize = (bytes: number) =>
	bytes >= 1e9
		? gb(bytes)
		: bytes >= 1e6
		? `${Math.round(bytes / 1e6)} MB`
		: `${(bytes / 1e6).toFixed(1)} MB`;
// what is here of the pack but not all of it, while what is chosen is: parts not in use are missing
const restMissing = (p: PackStatus) =>
	(p.state === 'ready' || p.state === 'on') && p.have < p.size;
// what has arrived so far: megabytes below one gigabyte, or a slow connection shows "0.0 GB" for minutes
const amount = (bytes: number) =>
	bytes < 1e9 ? `${Math.floor(bytes / 1e6)} MB` : gb(bytes);

// Every byte is here, yet the pack is neither on nor known to be complete: files copied in by
// hand, a lost checksum cache, or a deleted DLL. Switching on checks them and puts everything in place;
// the check behind Play keeps such a folder safe in the meantime.
const unchecked = (p: PackStatus) => p.state === 'incomplete' && p.have >= p.size;

const pill = (p: PackStatus) =>
	p.busy === 'download'
		? { cls: 'is-progress', text: `Downloading ${Math.floor((p.have / p.size) * 100)}%` }
		: p.busy === 'verify'
		? { cls: 'is-progress', text: 'Checking files' }
		: p.state === 'on'
		? { cls: 'is-live', text: 'On' }
		: p.state === 'ready'
		? { cls: '', text: 'Downloaded' }
		: unchecked(p)
		? { cls: 'is-accent', text: 'Found on disk' }
		: p.state === 'incomplete'
		? { cls: 'is-accent', text: p.wish ? 'Paused' : 'Incomplete' }
		: null;

/** What the player should know right now, under the row. */
const hint = (p: PackStatus) =>
	p.busy === 'download'
		? // speed first: spinner, speed, then how much and which file
		  `${p.speed !== undefined ? `${formatSpeed(p.speed)} · ` : ''}${amount(p.have)} of ${gb(
				p.size
		  )}${p.current ? ` · ${p.current}` : ''}`
		: p.busy === 'verify'
		? `Checking ${p.current ?? 'the files'}…`
		: p.changing
		? 'Play will bring the game folder in line with the parts chosen below.'
		: p.pending && p.wish
		? 'Downloaded. Play will switch it on once the game is closed.'
		: p.pending
		? 'Play will switch it off once the game is closed.'
		: unchecked(p)
		? 'The files are here. Switching on checks them first, which takes a minute.'
		: p.state === 'incomplete'
		? `${amount(p.have)} of ${gb(p.size)} are here.`
		: p.wish && p.empty
		? 'No part is chosen, so nothing is switched on.'
		: restMissing(p)
		? `${amount(p.size - p.have)} of parts that are not in use are still to be fetched.`
		: p.state === 'ready'
		? `Off. The files stay on disk (${gb(p.have)}), switching on is instant.`
		: null;

/** What is said under a part with several choices. */
const choiceNote = (m: PackModuleStatus) =>
	m.blockedBy.length
		? `Needs ${m.blockedBy.join(' and ')}.`
		: [m.notes, m.values.find(v => v.id === m.value)?.notes]
				.filter(Boolean)
				.join(' ');

/** The parts of a pack: boxes for those that are on or off, a row of choices for the others. */
const PackParts = ({ pack: p }: { pack: PackStatus }) => {
	const set = api.packs.setModule.useMutation();
	const pick = (m: PackModuleStatus, value: string) => {
		if (value !== m.value) set.mutate({ id: p.id, module: m.id, value });
	};
	const boxes = p.modules.filter(m => m.simple);
	const choices = p.modules.filter(m => !m.simple);
	return (
		<dl className="ss-facts col-span-2 pt-1">
			{boxes.length > 0 && (
				<>
					<dt>Parts</dt>
					<dd className="grid grid-cols-2 gap-x-[24px] gap-y-[2px]">
						{boxes.map(m => {
							const blocked = m.blockedBy.length > 0;
							const on = m.value !== 'off' && !blocked;
							return (
								<button
									key={m.id}
									type="button"
									role="checkbox"
									aria-checked={on}
									aria-label={m.title}
									disabled={blocked}
									title={
										blocked ? `Needs ${m.blockedBy.join(' and ')}.` : m.notes || undefined
									}
									className="-mx-[4px] flex min-w-0 cursor-pointer items-center gap-[8px] rounded-[6px] px-[4px] py-[3px] text-left hocus:bg-raised disabled:pointer-events-none disabled:opacity-45 [&_*]:cursor-pointer"
									onClick={() => pick(m, m.value === 'off' ? 'on' : 'off')}
								>
									<span
										className={`flex h-[16px] w-[16px] flex-none items-center justify-center rounded-[4px] border ${
											on ? 'border-accent bg-accent' : 'border-lineStrong'
										}`}
									>
										{on && <Check size={12} strokeWidth={3} className="!text-accentInk" />}
									</span>
									<span className="min-w-0 truncate !text-[13.5px] !leading-[18px]">
										{m.title}
									</span>
									<span className="ml-auto flex-none !text-[12px] !leading-[18px] tabular-nums text-faint">
										{partSize(m.values[0]?.size ?? 0)}
									</span>
								</button>
							);
						})}
					</dd>
				</>
			)}
			{choices.map(m => {
				const blocked = m.blockedBy.length > 0;
				const note = choiceNote(m);
				return (
					<Fragment key={m.id}>
						<dt>{m.title}</dt>
						<dd className="flex min-w-0 flex-col gap-[4px]">
							<div
								role="radiogroup"
								aria-label={m.title}
								className="flex flex-wrap items-center gap-[4px]"
							>
								{[{ id: 'off', title: 'Off', size: 0 }, ...m.values].map(v => {
									const picked = v.id === m.value;
									return (
										<button
											key={v.id}
											type="button"
											role="radio"
											aria-checked={picked}
											disabled={blocked}
											className={`ss-btn ${picked ? 'ss-btn-ghost' : 'ss-btn-quiet'}`}
											onClick={() => pick(m, v.id)}
										>
											{v.title}
											{v.size > 0 && (
												<span className="font-normal opacity-70">{partSize(v.size)}</span>
											)}
										</button>
									);
								})}
							</div>
							{note && (
								<span className="!text-[13px] !leading-[18px] text-muted">{note}</span>
							)}
						</dd>
					</Fragment>
				);
			})}
		</dl>
	);
};

const PackRow = ({ pack: p }: { pack: PackStatus }) => {
	const set = api.packs.set.useMutation();
	const fetchRest = api.packs.fetchRest.useMutation();
	const pause = api.packs.pause.useMutation();
	const remove = api.packs.remove.useMutation();
	// removing asks once more, in place
	const [confirm, setConfirm] = useState(false);

	const on = p.wish ?? p.state === 'on';
	const label = pill(p);
	const text = hint(p);
	// a pack the server no longer offers can be switched and removed, but not fetched
	const canFetch = p.offered || p.state === 'ready' || p.state === 'on';
	const hasFiles = p.state !== 'absent';

	return (
		<div className="ss-setting">
			<div className="min-w-0">
				<p className="ss-setting-label">
					{p.title}
					{label && <span className={`ss-pill ${label.cls}`}>{label.text}</span>}
				</p>
				<p className="ss-setting-note">
					{p.notes}{' '}
					{p.credit.url ? (
						<>
							By{' '}
							<a
								href={p.credit.url}
								target="_blank"
								rel="noreferrer"
								className="cursor-pointer text-inherit underline underline-offset-2 hover:text-ink"
							>
								{p.credit.name}
							</a>
							.{' '}
						</>
					) : (
						p.credit.name && `By ${p.credit.name}. `
					)}
					{p.state === 'absent' && `${gb(p.size)} download.`}
				</p>
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={on}
				aria-label={p.title}
				className="ss-switch"
				disabled={!canFetch && !on}
				onClick={() => {
					setConfirm(false);
					set.mutate({ id: p.id, on: !on });
				}}
			/>

			{(text || p.error || p.busy || hasFiles) && (
				<div className="col-span-2 flex min-w-0 flex-col gap-2 pt-1">
					{p.busy && (
						<div className="ss-progress">
							<div
								className="ss-progress-fill"
								style={{ width: `${Math.min(100, Math.ceil((100 * p.have) / Math.max(1, p.size)))}%` }}
							/>
						</div>
					)}
					{p.error && (
						<p className="flex items-start gap-2 text-[13px] leading-[18px] text-rage [&_*]:text-inherit">
							<AlertTriangle size={15} className="mt-[1px] flex-none" />
							{p.error.message}
						</p>
					)}
					<div className="flex min-w-0 items-center gap-2">
						<p className="ss-setting-note flex min-w-0 flex-grow items-center gap-2 tabular-nums [&_*]:text-inherit">
							{p.busy && <Spinner size={14} />}
							<span className="truncate">{text}</span>
						</p>
						{p.busy && (
							<button
								type="button"
								className="ss-btn ss-btn-quiet"
								onClick={() => pause.mutate(p.id)}
							>
								<Pause size={14} />
								Pause
							</button>
						)}
						{!p.busy && p.state === 'incomplete' && canFetch && (
							<button
								type="button"
								className="ss-btn ss-btn-ghost"
								onClick={() => set.mutate({ id: p.id, on: true })}
							>
								<Play size={14} />
								{unchecked(p) ? 'Check and switch on' : p.wish ? 'Resume' : 'Download the rest'}
							</button>
						)}
						{!p.busy && restMissing(p) && p.offered && (
							<button
								type="button"
								className="ss-btn ss-btn-ghost"
								title="Fetch the parts that are not in use too, so they can be switched on at once"
								onClick={() => fetchRest.mutate(p.id)}
							>
								<Download size={14} />
								Download the rest
							</button>
						)}
						{!p.busy &&
							hasFiles &&
							(confirm ? (
								<>
									<button
										type="button"
										className="ss-btn ss-btn-quiet"
										onClick={() => setConfirm(false)}
									>
										Keep
									</button>
									<button
										type="button"
										className="ss-btn ss-btn-danger-solid"
										onClick={() => {
											setConfirm(false);
											remove.mutate(p.id);
										}}
									>
										Remove {gb(p.have)}
									</button>
								</>
							) : (
								<button
									type="button"
									className="ss-btn ss-btn-quiet"
									title="Switch the pack off and free its disk space"
									onClick={() => setConfirm(true)}
								>
									<Trash2 size={14} />
									Remove files
								</button>
							))}
					</div>
				</div>
			)}
			{p.modules.length > 0 && <PackParts pack={p} />}
		</div>
	);
};

// DXVK: a second switch, saying what it is, what it needs and a few facts, with version 2.7.1 as
// a choice. The texts live here: the mod is fixed in the launcher
// (packsCore.ts), not described by the server. What a version needs is what the DXVK project says
// in its release notes (2.7 and 3.0) and on its wiki page "Driver support", not a test of ours.
// The figures are from a test client on 2026-10-06.
const DXVK_VERSION_INFO: Record<string, { label: string; needs: string }> = {
	'3.1.1': {
		label: 'newest',
		// the 3.0 notes: on those AMD cards it "will generally work", with severe performance issues
		// (1.2.3 and 1.2.4 said "does not run" here, which the notes do not say)
		needs:
			'A graphics card with a current driver that supports Vulkan 1.4. On AMD Radeon RX 5000 and RX 6000 cards on Windows the DXVK project reports severe performance problems with this version: pick 2.7.1 there.'
	},
	'2.7.1': {
		label: 'for AMD Radeon RX 5000 and RX 6000',
		// the 2.7 notes: VK_KHR_maintenance5 is required, which "will primarily affect Windows users
		// on AMD Polaris and Vega GPUs"
		needs:
			'A graphics card with a current driver. The DXVK project advises owners of AMD Radeon RX 5000 and RX 6000 cards on Windows to stay on this older version. It no longer supports AMD Radeon RX 400, RX 500 and Vega cards on Windows.'
	}
};
const DXVK_FACTS: [string, string][] = [
	[
		'Our test',
		'Stormwind with HD graphics at 2560x1440: 2.2 GB of memory in use instead of 3.1 GB, with either version, the same image.'
	],
	[
		'Good to know',
		'It is one file, d3d9.dll, next to WoW.exe; switching off removes it. Shaders are built on first use, so the first minutes can stutter. Some virus scanners flag the file by mistake. If the game no longer starts, switch it off.'
	]
];

const DxvkRow = ({ mod: m }: { mod: ModStatus }) => {
	const set = api.packs.setMod.useMutation();
	const pick = api.packs.setModVersion.useMutation();
	const on = m.wish ?? m.state === 'on';
	// the version in use is not the picked one (yet): the game is running, or fetching it failed
	const stale =
		m.activeVersion && m.activeVersion !== m.version ? m.activeVersion : undefined;
	const info = DXVK_VERSION_INFO[m.version];
	// without a Vulkan driver it cannot work; switching OFF must always be possible
	const blocked = !on && (!m.vulkan || (!m.offered && m.state === 'absent'));
	const label = m.busy
		? { cls: 'is-progress', text: `Downloading ${Math.floor((m.have / m.size) * 100)}%` }
		: m.state === 'on'
		? { cls: 'is-live', text: 'On' }
		: null;
	const text = m.busy
		? `${m.speed !== undefined ? `${formatSpeed(m.speed)} · ` : ''}${amount(m.have)} of ${amount(m.size)}`
		: m.pending && m.wish && stale
		? `Version ${stale} is in use. Play will replace it with ${m.version} once the game is closed.`
		: m.pending && m.wish
		? 'Downloaded. Play will switch it on once the game is closed.'
		: m.pending
		? 'Play will switch it off once the game is closed.'
		: !m.vulkan
		? 'No Vulkan driver was found on this PC, so DXVK cannot work here. Update the graphics driver first.'
		: stale
		? `Version ${stale} is in use.`
		: m.foreign && m.state !== 'on'
		? 'Another d3d9.dll is in the game folder. Switching on moves it to Data\\_packs\\replaced.'
		: null;

	return (
		<div className="ss-setting">
			<div className="min-w-0">
				<p className="ss-setting-label">
					DXVK
					<span className="text-[13px] font-normal text-faint">
						{m.activeVersion ?? m.version}
					</span>
					{label && <span className={`ss-pill ${label.cls}`}>{label.text}</span>}
				</p>
				<p className="ss-setting-note">
					Draws the game through Vulkan instead of Direct3D 9. The game then needs
					far less of its 4 GB of memory, which helps prevent out-of-memory
					crashes: with HD graphics, a high render distance, in cities. By the{' '}
					<a
						href="https://github.com/doitsujin/dxvk"
						target="_blank"
						rel="noreferrer"
						className="cursor-pointer text-inherit underline underline-offset-2 hover:text-ink"
					>
						DXVK project
					</a>
					.
				</p>
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={on}
				aria-label="DXVK"
				className="ss-switch"
				disabled={blocked}
				onClick={() => set.mutate({ id: m.id, on: !on })}
			/>

			<div className="col-span-2 flex min-w-0 flex-col gap-2 pt-1">
				{m.busy && (
					<div className="ss-progress">
						<div
							className="ss-progress-fill"
							style={{ width: `${Math.min(100, Math.ceil((100 * m.have) / Math.max(1, m.size)))}%` }}
						/>
					</div>
				)}
				{m.error && (
					<p className="flex items-start gap-2 text-[13px] leading-[18px] text-rage [&_*]:text-inherit">
						<AlertTriangle size={15} className="mt-[1px] flex-none" />
						{m.error.message}
					</p>
				)}
				{text && (
					<p
						className={
							'ss-setting-note flex min-w-0 items-center gap-2 tabular-nums [&_*]:text-inherit' +
							(!m.busy && !m.pending && !m.vulkan ? ' !text-progress' : '')
						}
					>
						{m.busy && <Spinner size={14} />}
						<span>{text}</span>
					</p>
				)}
				<dl className="ss-facts">
					{m.versions.length > 1 && (
						<>
							<dt>Version</dt>
							<dd className="flex flex-wrap items-center gap-1">
								{m.versions.map(v => (
									<button
										key={v}
										type="button"
										aria-pressed={v === m.version}
										className={`ss-btn ${
											v === m.version ? 'ss-btn-ghost' : 'ss-btn-quiet'
										}`}
										disabled={!!m.busy}
										onClick={() => {
											if (v !== m.version) pick.mutate({ id: m.id, version: v });
										}}
									>
										{v}
										{DXVK_VERSION_INFO[v] && (
											<span className="font-normal opacity-70">
												{DXVK_VERSION_INFO[v].label}
											</span>
										)}
									</button>
								))}
							</dd>
						</>
					)}
					{info && (
						<>
							<dt>Needs</dt>
							<dd className="!text-[13px] !leading-[18px] text-muted">{info.needs}</dd>
						</>
					)}
					{DXVK_FACTS.map(([k, v]) => (
						<Fragment key={k}>
							<dt>{k}</dt>
							<dd className="!text-[13px] !leading-[18px] text-muted">{v}</dd>
						</Fragment>
					))}
				</dl>
			</div>
		</div>
	);
};

// The graphics mod: our Direct3D 9 proxy as a switch, off = the plain client's graphics. Its
// files come with the launcher (gfxCore.ts); the texts live here. Every effect has a key of its
// own in the game.
const GFX_NAME = 'WoW Vanilla Remastered';
const GFX_TAGLINE = 'A Complete Visual Overhaul';
const GFX_FACTS: [string, string][] = [
	[
		'In the game',
		'Ctrl + Shift + F8 shows the list of effects with their keys; each can be switched while playing. Scroll Lock switches all of them off and on.'
	],
	[
		'Needs',
		'DXVK switched on (the switch above): without it most of the effects stay off on most graphics cards. The effects cost frames, more so at high resolutions.'
	],
	[
		'Good to know',
		'All of it is in the cmproxy folder inside the game folder: cmproxy.dll, its shaders and its settings (cmproxy.ini). It is loaded through dlls.txt. Switching off only takes it out of dlls.txt: the game then draws exactly as the plain client does, and the files and your settings stay.'
	],
	[
		'Updates',
		'A new version of the mod needs no new launcher: the launcher fetches it from the server when it starts and puts it in place while the game is closed. Your settings are kept.'
	]
];

const GfxRow = ({ gfx: g }: { gfx: GfxStatus }) => {
	const set = api.packs.setGfx.useMutation();
	const on = g.wish ?? g.state === 'on';
	// without the loader it cannot work; switching OFF must always be possible
	const blocked = !on && !g.loader;
	const label = g.state === 'on' ? { cls: 'is-live', text: 'On' } : null;
	// What the player should know right now. More than one can be true at once (a build placed by
	// hand AND no DXVK), so each gets its line; the one about another build carries the button.
	const notes: { text: string; warn?: boolean; take?: boolean }[] = [];
	if (g.pending)
		notes.push({
			text: g.wish
				? 'Play will switch it on once the game is closed.'
				: 'Play will switch it off once the game is closed.'
		});
	if (!g.loader)
		notes.push({
			text: 'This game folder has no ssloader.dll, so the mod cannot be loaded. Update the game files first.',
			warn: true
		});
	else if (on && !g.dxvk && !g.pending)
		notes.push({
			text: 'DXVK is off. Most of the effects need it: switch DXVK on above.',
			warn: true
		});
	if (g.update?.state === 'fetching') notes.push({ text: `Version ${g.update.version} is being downloaded.` });
	else if (g.update?.state === 'failed')
		notes.push({
			text: `Version ${g.update.version} could not be downloaded. The launcher will try again later.`,
			warn: true
		});
	else if (g.update?.state === 'launcher')
		notes.push({ text: `Version ${g.update.version} is out. It needs a newer launcher.` });
	if (g.foreign)
		notes.push({
			text: `Another build of the mod is in the game folder, placed by hand. It stays in use until you switch to this launcher's (${g.version}); your settings are kept.`,
			take: !g.pending
		});
	else if (g.outdated)
		notes.push({
			text: `An older version is in the game folder. ${g.version} will take its place when you switch it on or press Play.`
		});

	return (
		<div className="ss-setting">
			<div className="min-w-0">
				<p className="ss-setting-label">
					{GFX_NAME}
					{/* tagged where nobody can miss it */}
					<span className="ss-pill is-progress is-plain">Experimental</span>
					<span className="text-[13px] font-normal text-faint">
						{g.foreign ? 'another build' : g.version}
					</span>
					{label && <span className={`ss-pill ${label.cls}`}>{label.text}</span>}
				</p>
				<p className="text-[13px] font-medium leading-[18px] text-muted">{GFX_TAGLINE}</p>
				<p className="ss-setting-note !text-progress">
					Experimental: the mod is still being built. Expect visual glitches now
					and then, and a cost in frames. New versions arrive by themselves.
				</p>
				<p className="ss-setting-note">
					Our own effects on top of the game: sun and moon shadows cast by
					everything, soft shading in corners, volumetric clouds, haze and sun rays,
					water with waves, terrain, objects and fog that reach further, and a final polish of
					the image: colour grading, sharpening and bloom. Switched off, the game looks
					exactly as it always did.
				</p>
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={on}
				aria-label={GFX_NAME}
				className="ss-switch"
				disabled={blocked}
				onClick={() => set.mutate({ on: !on })}
			/>

			<div className="col-span-2 flex min-w-0 flex-col gap-2 pt-1">
				{g.error && (
					<p className="flex items-start gap-2 text-[13px] leading-[18px] text-rage [&_*]:text-inherit">
						<AlertTriangle size={15} className="mt-[1px] flex-none" />
						{g.error.message}
					</p>
				)}
				{notes.map(n => (
					<p
						key={n.text}
						className={
							'ss-setting-note flex min-w-0 flex-wrap items-center gap-2 [&_*]:text-inherit' +
							(n.warn ? ' !text-progress' : '')
						}
					>
						<span>{n.text}</span>
						{n.take && (
							<button
								type="button"
								className="ss-btn ss-btn-quiet"
								onClick={() => set.mutate({ on: true, replace: true })}
							>
								Use this launcher&apos;s version
							</button>
						)}
					</p>
				))}
				<dl className="ss-facts">
					{GFX_FACTS.map(([k, v]) => (
						<Fragment key={k}>
							<dt>{k}</dt>
							<dd className="!text-[13px] !leading-[18px] text-muted">{v}</dd>
						</Fragment>
					))}
				</dl>
			</div>
		</div>
	);
};

/** The Mods tab: the HD pack, DXVK and the graphics mod, each with its own switch. */
const ModsTab = () => {
	const [status, setStatus] = useState<PacksStatus>({ loaded: false, packs: [], mods: [] });
	api.packs.observe.useSubscription(undefined, { onData: setStatus });
	const scroller = useEdgeFade<HTMLDivElement>();
	const offers = status.packs.length || status.mods.length || status.gfx;

	return (
		<div className="ss-surface flex min-h-0 grow flex-col !p-3">
			<div ref={scroller} className="-m-3 flex min-h-0 grow flex-col gap-3 overflow-y-auto p-3">
				{!status.loaded ? (
					<Spinner className="m-auto text-muted" />
				) : offers ? (
					<section>
						<h4 className="mb-1">Graphics</h4>
						{status.packs.map(p => (
							<PackRow key={p.id} pack={p} />
						))}
						{status.mods.map(m => (
							<DxvkRow key={m.id} mod={m} />
						))}
						{status.gfx && <GfxRow gfx={status.gfx} />}
					</section>
				) : (
					<p className="ss-setting-note m-auto">
						No mods are offered at the moment.
					</p>
				)}
			</div>
		</div>
	);
};

export default ModsTab;
