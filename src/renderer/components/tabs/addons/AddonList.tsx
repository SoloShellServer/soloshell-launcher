import { type ReactNode, useEffect, useRef, useState } from 'react';

import { type AddonData } from '~main/types';
import Spinner from '~renderer/ui/Spinner';

import AddonListItem, { type Presence } from './AddonListItem';

type Props = {
	addons: AddonData[];
	presence: Presence;
	loading: boolean;
	/** shown when there is nothing to list */
	empty: { title: string; text: ReactNode };
	/**
	 * The list starts at its top again when this changes (tab, search) - not on every new array,
	 * or each download's progress would fold it up.
	 */
	resetKey?: string;
};

// Rows drawn at first, and added whenever the end of them comes within REACH px of the visible
// part: all 500-plus of the classic collection at once took ~320 ms per switch to Browse.
const FIRST_ROWS = 30;
const MORE_ROWS = 60;
const REACH = 600;
/** .ss-row: 8 + 20 + 18 + 8, plus 2 between rows */
const ROW_HEIGHT = 56;

/** The nearest ancestor that scrolls: the rows are clipped by it, not by the window. */
const scrollingAncestor = (el: HTMLElement | null) => {
	let node = el?.parentElement ?? null;
	while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
	return node;
};

const AddonList = ({ addons, presence, loading, empty, resetKey = '' }: Props) => {
	const [drawn, setDrawn] = useState(FIRST_ROWS);
	const tail = useRef<HTMLDivElement>(null);
	useEffect(() => {
		setDrawn(FIRST_ROWS);
	}, [resetKey]);

	const rest = addons.length - drawn;
	useEffect(() => {
		const marker = tail.current;
		if (rest <= 0 || !marker) return;
		const watcher = new IntersectionObserver(
			seen => {
				if (seen.some(s => s.isIntersecting)) setDrawn(n => Math.min(n + MORE_ROWS, addons.length));
			},
			{ root: scrollingAncestor(marker), rootMargin: `0px 0px ${REACH}px 0px` }
		);
		watcher.observe(marker);
		return () => watcher.disconnect();
	}, [rest, addons.length]);

	if (addons.length)
		return (
			<div className="flex flex-col">
				{addons.slice(0, drawn).map(addon => (
					<AddonListItem key={addon.folder} presence={presence} {...addon} />
				))}
				{/* the rows still to come, as space: keeps the scroll bar honest */}
				{rest > 0 && <div ref={tail} aria-hidden style={{ height: rest * ROW_HEIGHT }} />}
			</div>
		);
	if (loading)
		return (
			<div className="flex grow items-center justify-center gap-2 text-muted">
				<Spinner size={18} />
				<p className="s1 text-muted">Looking at your addons…</p>
			</div>
		);
	return (
		<div className="flex grow flex-col items-center justify-center gap-1 px-5 text-center">
			<p className="font-display text-[18px] font-extrabold leading-[24px]">{empty.title}</p>
			<div className="s1 text-muted [&_*]:text-inherit [&_*]:[font-size:inherit]">{empty.text}</div>
		</div>
	);
};

export default AddonList;
