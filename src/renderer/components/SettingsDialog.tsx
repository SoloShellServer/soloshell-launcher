import { FolderCog, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { type PreferencesSchema } from '~common/schemas';
import { api } from '~renderer/api';
import DialogClose from '~renderer/ui/DialogClose';
import { Tick } from '~renderer/ui/fields';
import ModalTrigger from '~renderer/ui/ModalTrigger';
import PathText from '~renderer/ui/PathText';

import GameFolderDialog from './GameFolderDialog';

type Options = Pick<PreferencesSchema, 'reopenLauncher' | 'rememberPosition' | 'cleanWdb'>;

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
	<section className="flex flex-col gap-1">
		<h4>{title}</h4>
		{children}
	</section>
);

/** The clean re-install asks once more: it replaces everything in the game folder. */
const CleanReinstall = ({ onDone }: { onDone: () => void }) => {
	const update = api.updater.update.useMutation();
	return (
		<ModalTrigger
			closeOnBackdrop
			content={cancel => (
				<div className="ss-dialog !w-[440px]">
					<DialogClose onClose={cancel} />
					<h3 className="text-progress">Clean re-install</h3>
					<p>
						Everything in the game folder will be deleted - your addons, settings and macros too - and
						the whole game will be downloaded again. The HD pack and DXVK fetched in the Mods tab will
						be kept.
					</p>
					<div className="flex justify-end gap-2">
						<button type="button" className="ss-btn ss-btn-quiet" onClick={cancel}>
							Cancel
						</button>
						<button
							type="button"
							className="ss-btn ss-btn-danger-solid"
							onClick={async () => {
								await update.mutateAsync({ clean: true });
								cancel();
								onDone();
							}}
						>
							<Trash2 size={15} />
							Delete everything and download again
						</button>
					</div>
				</div>
			)}
		>
			{ask => (
				<button type="button" className="ss-btn ss-btn-danger" onClick={ask}>
					<RotateCcw size={15} />
					Clean re-install
				</button>
			)}
		</ModalTrigger>
	);
};

/** The launcher's own settings, behind the gear in the top bar. */
const SettingsDialog = ({ onClose }: { onClose: () => void }) => {
	const settings = api.settings.read.useQuery();
	const change = api.settings.change.useMutation();
	const verify = api.updater.verify.useMutation();
	const saved = settings.data;
	const [draft, setDraft] = useState<Partial<Options>>({});
	const value = <K extends keyof Options>(key: K) => (draft[key] ?? saved?.[key]) as Options[K];
	const edit = <K extends keyof Options>(key: K) => (next: Options[K]) =>
		setDraft(d => ({ ...d, [key]: next }));
	const leave = () => {
		setDraft({});
		onClose();
	};

	return (
		<form
			className="ss-dialog !w-[520px] whitespace-nowrap"
			onSubmit={async e => {
				e.preventDefault();
				if (Object.keys(draft).length) await change.mutateAsync(draft);
				leave();
			}}
		>
			<DialogClose onClose={leave} />
			<h3 className="text-accent">Settings</h3>

			<Group title="Launcher">
				<Tick on={!!value('reopenLauncher')} onChange={edit('reopenLauncher')}>
					Show the launcher again when the game closes
				</Tick>
				<Tick on={!!value('rememberPosition')} onChange={edit('rememberPosition')}>
					Remember the window's position and size
				</Tick>
			</Group>

			<Group title="Game">
				<div className="flex items-center gap-2 pl-2">
					<span className="shrink-0">Game folder:</span>
					{saved?.clientDir ? (
						<PathText
							path={saved.clientDir}
							className="grow font-mono text-[12px] leading-[18px] text-muted"
						/>
					) : (
						<span className="grow text-muted">not chosen yet</span>
					)}
					<ModalTrigger
						closeOnBackdrop={saved?.isPortable}
						content={done => (
							<GameFolderDialog
								onClose={() => {
									done();
									leave();
								}}
							/>
						)}
					>
						{open => (
							<button type="button" className="ss-btn ss-btn-quiet" onClick={open}>
								<FolderCog size={15} />
								Change
							</button>
						)}
					</ModalTrigger>
				</div>
				<Tick on={!!value('cleanWdb')} onChange={edit('cleanWdb')}>
					Empty the WDB cache each time the game starts
				</Tick>
			</Group>

			<Group title="Repair">
				<div className="flex gap-2 pl-2">
					<button
						type="button"
						className="ss-btn ss-btn-quiet"
						onClick={async () => {
							await verify.mutateAsync();
							leave();
						}}
					>
						<ShieldCheck size={15} />
						Check the game files
					</button>
					<CleanReinstall onDone={leave} />
				</div>
			</Group>

			<div className="flex justify-end">
				<button type="submit" className="ss-btn ss-btn-primary" disabled={change.isLoading}>
					Save
				</button>
			</div>
		</form>
	);
};

export default SettingsDialog;
