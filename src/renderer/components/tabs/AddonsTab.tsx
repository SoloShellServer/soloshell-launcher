import { type CSSProperties, useEffect, useState } from 'react';
import { Check, Plus, RefreshCw, Search, X } from 'lucide-react';

import { type AddonData, type AddonsStatus } from '~main/types';
import { api } from '~renderer/api';
import useEdgeFade from '~renderer/hooks/useEdgeFade';
import ModalTrigger from '~renderer/ui/ModalTrigger';
import Spinner from '~renderer/ui/Spinner';

import AddonList from './addons/AddonList';
import { type Presence } from './addons/AddonListItem';
import CustomAddonDialog from './addons/CustomAddonDialog';
import { plainText, sortKey } from './addons/addonUi';

const VIEWS = ['installed', 'browse'] as const;
type View = (typeof VIEWS)[number];

const search = (l: AddonData[], filter: string) => {
	const f = filter.trim().toLocaleLowerCase();
	return l
		.filter(
			a =>
				!f ||
				[a.folder, plainText(a.toc?.Title), plainText(a.toc?.Notes)].some(s =>
					s.toLocaleLowerCase().includes(f)
				)
		)
		.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
};

const INSTALLED: AddonData['status'][] = [
	'upToDate',
	'outOfDate',
	'heldBack',
	'modified',
	'bundled',
	'unknown'
];

/** The Addons tab: what is installed, what the catalog offers, a search over both. */
const AddonsTab = () => {
	const [data, setData] = useState<AddonsStatus>({ state: 'verifying', addons: {}, available: [] });
	api.addons.observe.useSubscription(undefined, { onData: setData });
	const recheck = api.addons.verify.useMutation();
	const updateAll = api.addons.update.useMutation();

	const [view, setView] = useState<View>('installed');
	const [filter, setFilter] = useState('');
	const scroller = useEdgeFade<HTMLDivElement>();
	// another view or search starts at the top, where its first rows are
	// a block, not an arrow's value: scrollTo returns a promise in newer Chromium (Electron 45), and an
	// effect that returns one makes React call it on unmount ("c is not a function")
	useEffect(() => {
		scroller.current?.scrollTo(0, 0);
	}, [view, filter, scroller]);

	const installed = Object.values(data.addons);
	const catalog = data.available.filter(a => !(a.folder in data.addons));
	const updates = installed.filter(a => a.status === 'outOfDate').length;
	const updating = installed.some(a => a.status === 'downloading');
	const verifying = data.state !== 'done';

	// the status of each folder name, for the libraries a .toc asks for
	const presence: Presence = {};
	for (const offer of data.available) presence[offer.folder] = 'available';
	for (const addon of installed)
		presence[addon.folder] =
			addon.progress ?? (INSTALLED.includes(addon.status) ? 'installed' : 'available');

	// Browse: the maintained git addons first, then the frozen classic collection
	const groups =
		view === 'installed'
			? [
					{
						key: 'installed',
						title: '',
						hint: '',
						addons: search(installed, filter)
					}
			  ]
			: [
					{
						key: 'git',
						title: 'Maintained',
						hint: 'updates from their authors',
						addons: search(
							catalog.filter(a => a.source !== 'server'),
							filter
						)
					},
					{
						key: 'server',
						title: 'Classic 1.12 collection',
						hint: 'as of 2019, from our server',
						addons: search(
							catalog.filter(a => a.source === 'server'),
							filter
						)
					}
			  ];
	const shownCount = groups.reduce((n, g) => n + g.addons.length, 0);
	const other = view === 'installed' ? 'Browse' : 'Installed';

	return (
		<div className="ss-surface flex min-h-0 flex-grow flex-col gap-2 !p-3">
			{/* the website's tabs: labels over the hairline, the
			    accent underline slides to the open one */}
			<div className="-mx-3 -mt-3 flex items-center justify-between gap-3 border-b border-line px-3">
				<div
					role="tablist"
					aria-label="Addons"
					className="ss-tabs"
					style={
						{
							'--tabs': VIEWS.length,
							'--tab': VIEWS.indexOf(view),
							'--tab-w': '150px'
						} as CSSProperties
					}
					onKeyDown={e => {
						// arrow keys, Home and End move between the tabs (WAI-ARIA)
						const at = VIEWS.indexOf(view);
						const next =
							e.key === 'ArrowRight'
								? VIEWS[(at + 1) % VIEWS.length]
								: e.key === 'ArrowLeft'
								? VIEWS[(at + VIEWS.length - 1) % VIEWS.length]
								: e.key === 'Home'
								? VIEWS[0]
								: e.key === 'End'
								? VIEWS[VIEWS.length - 1]
								: undefined;
						if (!next) return;
						e.preventDefault();
						setView(next);
						e.currentTarget
							.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)
							?.focus();
					}}
				>
					{VIEWS.map(v => (
						<button
							key={v}
							type="button"
							role="tab"
							data-view={v}
							aria-selected={view === v}
							tabIndex={view === v ? 0 : -1}
							className="ss-tab"
							onClick={() => setView(v)}
						>
							{v === 'installed' ? 'Installed' : 'Browse'}
							{v === 'installed' ? (
								<span className={updates ? 'ss-count is-accent' : 'ss-count'}>
									{updates
										? `${updates} update${updates > 1 ? 's' : ''}`
										: installed.length}
								</span>
							) : (
								<span className="ss-count">{catalog.length}</span>
							)}
						</button>
					))}
				</div>
				<label className="ss-field w-[230px]">
					<Search size={15} />
					<input
						placeholder="Search addons"
						value={filter}
						onChange={e => setFilter(e.target.value)}
						onKeyDown={e => e.key === 'Escape' && setFilter('')}
					/>
					{filter && (
						<button
							type="button"
							title="Clear"
							className="cursor-pointer [&_*]:cursor-pointer"
							onClick={() => setFilter('')}
						>
							<X size={14} />
						</button>
					)}
				</label>
			</div>

			<div
				ref={scroller}
				className="-mx-3 flex min-h-0 flex-grow flex-col overflow-y-auto overflow-x-hidden px-2 py-1"
			>
				{shownCount ? (
					groups.map(g =>
						g.addons.length ? (
							<section key={g.key} className="flex flex-col">
								{g.title && (
									<div className="flex items-baseline gap-3 px-3 pb-1 pt-2">
										<h4>{g.title}</h4>
										<span className="font-mono text-[11px] leading-[16px] tracking-[0.04em] text-faint">
											{g.addons.length} · {g.hint}
										</span>
									</div>
								)}
								<AddonList
									addons={g.addons}
									presence={presence}
									loading={false}
									empty={{ title: '', text: '' }}
									resetKey={`${view}|${filter}`}
								/>
							</section>
						) : null
					)
				) : (
					<AddonList
						addons={[]}
						presence={presence}
						loading={verifying}
						empty={
							filter.trim()
								? {
										title: `Nothing matches “${filter.trim()}”`,
										text: `Try another word, or look under ${other}.`
								  }
								: view === 'installed'
								? {
										title: 'No addons yet',
										text: 'Browse the catalog, or add an addon from its git address.'
								  }
								: data.available.length
								? {
										title: 'You have them all',
										text: 'Every addon in the catalog is installed.'
								  }
								: {
										title: 'The catalog is empty',
										text: 'The server sent no addons. Check again in a moment.'
								  }
						}
					/>
				)}
			</div>

			<div className="-mx-3 -mb-3 flex items-center justify-between gap-2 border-t border-line px-2 py-2">
				<div className="flex items-center gap-1">
					<button
						type="button"
						className="ss-btn ss-btn-quiet"
						disabled={verifying}
						onClick={() => recheck.mutate()}
					>
						{verifying ? <Spinner size={15} /> : <RefreshCw size={15} />}
						{verifying ? 'Checking…' : 'Check for updates'}
					</button>
					<ModalTrigger
						closeOnBackdrop
						autoFocus
						content={close => <CustomAddonDialog onClose={close} />}
					>
						{open => (
							<button
								type="button"
								className="ss-btn ss-btn-quiet"
								onClick={open}
							>
								<Plus size={15} />
								Add from git
							</button>
						)}
					</ModalTrigger>
				</div>
				{updating ? (
					<p className="s1 flex items-center gap-2 pr-2 text-muted">
						<Spinner size={15} /> Updating…
					</p>
				) : updates ? (
					<button
						type="button"
						className="ss-btn ss-btn-primary"
						onClick={() => updateAll.mutate({})}
					>
						Update all ({updates})
					</button>
				) : verifying ? null : (
					<p className="s1 flex items-center gap-2 pr-2 text-faint">
						<Check size={15} className="text-live" /> All up to date
					</p>
				)}
			</div>
		</div>
	);
};
export default AddonsTab;
