import { useState } from 'react';

import { api } from './api';
import Masthead from './components/Masthead';
import Motif from './components/Motif';
import PlayPanel from './components/PlayPanel';
import TopBar from './components/TopBar';
import { TABS, type TabId } from './components/tabs/list';
import NewsTab from './components/tabs/NewsTab';
import useKeyboardScope from './hooks/useKeyboardScope';
import Spinner from './ui/Spinner';

/**
 * The whole window: window buttons, header, the open tab, and the Play panel under it. The window
 * never scrolls: it is exactly as tall as the window (min-h-0: a flex item otherwise grows with
 * its content), header and Play panel keep their height, and the tab takes what is left and
 * scrolls inside its own section (each tab's ss-surface has its scrolling part).
 */
const Launcher = () => {
	const settings = api.settings.read.useQuery();
	const [tab, setTab] = useState<TabId>();
	useKeyboardScope();
	const View = TABS.find(t => t.id === tab)?.View ?? NewsTab;

	return (
		// overflow-clip, not hidden: the motif reaches out of the window, and a hidden overflow can
		// still be scrolled by focus or scrollIntoView, which once moved the whole window up
		<div className="relative isolate flex min-h-0 grow flex-col gap-3 overflow-clip border border-line bg-bg px-[44px] pb-[40px] pt-[32px]">
			<Motif className="pointer-events-none absolute right-[-300px] top-1/2 -z-10 h-[820px] w-[820px] -translate-y-1/2" />
			<TopBar />
			<Masthead tab={tab} onTab={setTab} />
			{settings.isLoading ? (
				<div className="flex grow items-center justify-center text-muted">
					<Spinner />
				</div>
			) : (
				<>
					<View />
					<PlayPanel />
				</>
			)}
		</div>
	);
};

export default Launcher;
