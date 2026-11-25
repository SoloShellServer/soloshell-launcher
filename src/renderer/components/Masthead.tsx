// the wide logo from website/design/logo, sized by scripts/brand-assets.py
import logo from '~renderer/assets/soloshell-logo.webp';

import { TABS, type TabId } from './tabs/list';

type Props = { tab?: TabId; onTab: (tab?: TabId) => void };

/**
 * The website's header: the logo, which leads back to the news, then the tabs; the open one is
 * underlined in the accent colour as on the site (.ss-nav-link).
 */
const Masthead = ({ tab, onTab }: Props) => (
	<header className="flex flex-none select-none items-center gap-3">
		<button
			type="button"
			title="News"
			onClick={() => onTab(undefined)}
			className="-ml-1 flex shrink-0 cursor-pointer items-center"
		>
			<img
				src={logo}
				alt="SoloShell"
				draggable={false}
				className="pointer-events-none h-[76px] w-[190px]"
			/>
		</button>
		<nav className="flex items-center gap-[2px]">
			{TABS.map(({ id, label }) => (
				<button
					key={id}
					type="button"
					className="ss-nav-link"
					aria-current={tab === id ? 'page' : undefined}
					onClick={() => onTab(id)}
				>
					{label}
				</button>
			))}
		</nav>
	</header>
);

export default Masthead;
