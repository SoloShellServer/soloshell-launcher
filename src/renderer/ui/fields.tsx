import cls from 'classnames';
import { FolderOpen } from 'lucide-react';
import { type InputHTMLAttributes, type ReactNode, forwardRef } from 'react';

import { api } from '~renderer/api';

/** A square that is filled while it is on, and its label; the settings dialog's options. */
export const Tick = ({
	on,
	onChange,
	children
}: {
	on: boolean;
	onChange: (on: boolean) => void;
	children: ReactNode;
}) => (
	<button
		type="button"
		role="checkbox"
		aria-checked={on}
		onClick={() => onChange(!on)}
		className="ss-tick"
	>
		<span className="ss-tick-box" aria-hidden="true" />
		<span>{children}</span>
	</button>
);

type FolderFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
	/** called with the folder picked in Windows' dialog */
	onPick: (folder: string) => void;
	pickTitle?: string;
};

/** A folder path to type in, or to pick with the button at its end. */
export const FolderField = forwardRef<HTMLInputElement, FolderFieldProps>(
	({ onPick, pickTitle, className, ...input }, ref) => {
		const chooseFolder = api.app.chooseFolder.useMutation();
		return (
			<span className={cls('ss-field is-square grow', className)}>
				<input ref={ref} type="text" spellCheck={false} {...input} />
				<button
					type="button"
					title="Choose a folder"
					className="flex cursor-pointer text-muted transition-colors hocus:text-accent [&_*]:cursor-pointer"
					onClick={async () => {
						const folder = await chooseFolder.mutateAsync({ title: pickTitle });
						if (folder) onPick(folder);
					}}
				>
					<FolderOpen size={16} />
				</button>
			</span>
		);
	}
);
FolderField.displayName = 'FolderField';
