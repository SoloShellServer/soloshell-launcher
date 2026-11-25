import { useState } from 'react';
import { Download, RotateCw } from 'lucide-react';

import { type SelfUpdateStatus } from '~main/types';
import { api } from '~renderer/api';

/** The launcher's own update (main/modules/selfUpdate.ts), left of the window buttons. */
const SelfUpdateNotice = () => {
	const [status, setStatus] = useState<SelfUpdateStatus>({ state: 'idle' });
	api.selfUpdate.observe.useSubscription(undefined, { onData: setStatus });
	const install = api.selfUpdate.install.useMutation();
	const openDownload = api.selfUpdate.openDownload.useMutation();

	if (status.state === 'idle') return null;

	if (status.state === 'downloading')
		return (
			<p className="s1 mr-2 self-center text-faint">
				Downloading launcher {status.version}… {status.percent}%
			</p>
		);

	const [label, Icon, onClick, title] =
		status.state === 'ready'
			? ([
					`Launcher ${status.version} ready · Restart`,
					RotateCw,
					() => install.mutate(),
					'Restart the launcher to finish the update'
			  ] as const)
			: ([
					`Launcher ${status.version} available · Download`,
					Download,
					() => openDownload.mutate(),
					'The new launcher could not be put in place here: get it from the download page and replace this one'
			  ] as const);

	return (
		<button
			type="button"
			title={title}
			onClick={onClick}
			className="mr-2 flex cursor-pointer items-center gap-1 self-center rounded-full bg-accentSoft px-3 py-[3px] text-accent transition-colors hover:bg-accent hover:text-accentInk [&_*]:cursor-pointer [&_*]:text-inherit"
		>
			<Icon size={13} />
			<span className="s1 font-semibold">{label}</span>
		</button>
	);
};

export default SelfUpdateNotice;
