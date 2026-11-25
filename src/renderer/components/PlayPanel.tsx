import { type ReactNode, useState } from 'react';

import { type UpdaterStatus } from '~main/types';
import { api } from '~renderer/api';
import ActionButton from '~renderer/ui/ActionButton';
import ModalTrigger from '~renderer/ui/ModalTrigger';

import AccountButton from './AccountButton';
import GameFolderDialog from './GameFolderDialog';
import UpdateFileList, { FilesToggle, countFiles } from './UpdateFileList';

/** The bar under the panel: how far along the check or the update is; -1 = not known yet. */
const ProgressBar = ({ progress }: { progress?: number }) => (
	<div className="ss-progress" data-unknown={progress === -1 || undefined}>
		{progress !== undefined && progress >= 0 && (
			<div
				className="ss-progress-fill"
				style={{ width: `${Math.min(100, Math.ceil(progress * 100))}%` }}
			/>
		)}
	</div>
);

const Lines = ({ children }: { children: ReactNode }) => (
	<div className="-mb-2 flex flex-col gap-2">{children}</div>
);

/**
 * The bottom of the window: what the game files are doing, the bar, and the one button that
 * makes sense now (Play, Update, Install, Retry), with the auto-login line right above it.
 */
const PlayPanel = () => {
	const [status, setStatus] = useState<UpdaterStatus>({ state: 'verifying' });
	api.updater.observe.useSubscription(undefined, { onData: setStatus });
	const settings = api.settings.read.useQuery();
	const version = settings.data?.version;

	const verify = api.updater.verify.useMutation();
	const update = api.updater.update.useMutation();
	const start = api.game.start.useMutation();

	// the update's file list stays folded under its summary until opened, from Update through
	// Updating to Up to date
	const [listOpen, setListOpen] = useState(false);
	const summary = (text: ReactNode) =>
		status.files?.length ? (
			<FilesToggle open={listOpen} onToggle={() => setListOpen(o => !o)}>
				{text}
			</FilesToggle>
		) : (
			<p className="s1 text-muted">{text}</p>
		);
	const list = listOpen && <UpdateFileList {...status} />;

	// Play asks the server first whether an update came out in the meantime
	const play = (
		<ActionButton busy={start.isLoading} onClick={() => start.mutate()}>
			Play
		</ActionButton>
	);
	const retry = <ActionButton onClick={() => verify.mutate()}>Retry</ActionButton>;

	let button: ReactNode;
	let text: ReactNode = status.message && <p className="s1 -mb-2 text-muted">{status.message}</p>;
	switch (status.state) {
		case 'verifying':
			button = <ActionButton disabled>Verifying</ActionButton>;
			break;
		case 'serverUnreachable':
			button = version ? play : retry;
			text = (
				<Lines>
					<div>
						<p>
							{/* a message: the server responded, but its file list was refused (no valid signature) */}
							<span className="text-progress">{status.message ?? 'The update server is not responding.'}</span>
						</p>
						<p className="s1 text-muted">
							{version ? `You can still play the version you have, ${version}.` : 'Please try again later.'}
						</p>
					</div>
				</Lines>
			);
			break;
		case 'noClient':
			button = (
				<ModalTrigger closeOnBackdrop content={done => <GameFolderDialog onClose={done} />}>
					{open => <ActionButton onClick={open}>Install</ActionButton>}
				</ModalTrigger>
			);
			break;
		case 'updateAvailable':
			button = <ActionButton onClick={() => update.mutate()}>Update</ActionButton>;
			text = (
				<Lines>
					<div>
						<p>
							{status.atLaunch
								? 'An update came out while the launcher was open.'
								: 'Update available!'}
						</p>
						{summary(
							<>
								{status.files && `${countFiles(status.files.length)} · `}
								total download size <span className="break-all text-ink">{status.message}</span>
							</>
						)}
					</div>
					{list}
				</Lines>
			);
			break;
		case 'updating':
			button = <ActionButton disabled>Updating</ActionButton>;
			if (status.files?.length)
				text = (
					<Lines>
						<div>
							<p>Updating…</p>
							{summary(`${status.done?.length ?? 0} of ${countFiles(status.files.length)} done`)}
						</div>
						{list}
					</Lines>
				);
			break;
		case 'upToDate':
			button = play;
			text = (
				<Lines>
					<div>
						<p>Everything up to date!</p>
						{summary(
							`Version: ${version ?? ''}${
								status.files?.length ? ` · updated ${countFiles(status.files.length)}` : ''
							}`
						)}
					</div>
					{list}
				</Lines>
			);
			break;
		case 'gameRunning':
			// Play opens another window beside it
			button = play;
			text = (
				<Lines>
					<div>
						<p>The game is already running.</p>
						<p className="s1 text-muted">
							Play opens another window, without the automatic login. Updates will be checked once the
							game is closed.
						</p>
					</div>
				</Lines>
			);
			break;
		case 'failed':
			button = retry;
			text = (
				<Lines>
					<div>
						<p className="break-words">
							<span className="text-progress">Error: </span>
							{status.message}
						</p>
						<p className="s1 text-muted">Retry checks the game files again.</p>
					</div>
				</Lines>
			);
			break;
	}

	return (
		// never squeezed: the open tab above gives way and scrolls instead (Launcher.tsx)
		<div className="flex flex-none items-end gap-4">
			<div className="flex grow flex-col justify-end gap-3">
				{text}
				<ProgressBar progress={status.progress} />
			</div>
			{/* the auto-login line sits right on Play: Play either logs in by itself or shows the
			    normal login; as wide as the button, so a long account name
			    sticks out on both sides instead of moving it */}
			<div className="flex w-[168px] flex-none flex-col items-center gap-2">
				<AccountButton />
				{button}
			</div>
		</div>
	);
};

export default PlayPanel;
