import { useState } from 'react';

import { api } from '~renderer/api';
import DialogClose from '~renderer/ui/DialogClose';
import { FolderField } from '~renderer/ui/fields';

/**
 * Where the game lives. The installed launcher installs into (or updates) the folder chosen here;
 * the portable one always uses the folder it is in, so there is nothing to choose.
 */
const GameFolderDialog = ({ onClose }: { onClose: () => void }) => {
	const settings = api.settings.read.useQuery();
	const change = api.settings.change.useMutation();
	const verify = api.updater.verify.useMutation();
	const portable = !!settings.data?.isPortable;
	const hasGame = api.settings.isGameFolder.useQuery(settings.data?.clientDir, {
		enabled: portable
	});
	const [folder, setFolder] = useState(settings.data?.clientDir ?? '');
	const [problem, setProblem] = useState<string>();

	if (portable)
		return (
			<div className="ss-dialog">
				<DialogClose onClose={onClose} />
				<h3 className="text-accent">Game folder</h3>
				<p className="text-muted">
					This is the portable launcher: the game folder is the folder it is in.
				</p>
				{hasGame.data === false && (
					<p>
						<span className="text-progress">No WoW.exe here. </span>
						Close the launcher, put SoloLauncher.exe into your game folder, and start it there.
					</p>
				)}
			</div>
		);

	return (
		<form
			className="ss-dialog"
			onSubmit={async e => {
				e.preventDefault();
				const chosen = folder.trim();
				if (!chosen) return setProblem('Choose a folder first.');
				try {
					await change.mutateAsync({ clientDir: chosen });
					void verify.mutateAsync();
					onClose();
				} catch (error) {
					setProblem(error instanceof Error ? error.message : String(error));
				}
			}}
		>
			<DialogClose onClose={onClose} />
			<h3 className="text-accent">Game folder</h3>
			<p className="text-muted">
				Choose the folder for the game. An empty folder gets the whole game; a folder with a 1.12
				client in it is brought up to date.
			</p>
			<FolderField
				value={folder}
				placeholder="C:\Games\SoloShell"
				pickTitle="The game folder"
				onChange={e => {
					setFolder(e.target.value);
					setProblem(undefined);
				}}
				onPick={picked => {
					setFolder(picked);
					setProblem(undefined);
				}}
			/>
			{problem && <p className="s1 text-progress">{problem}</p>}
			<div className="flex justify-end">
				<button type="submit" className="ss-btn ss-btn-primary" disabled={change.isLoading}>
					Use this folder
				</button>
			</div>
		</form>
	);
};

export default GameFolderDialog;
