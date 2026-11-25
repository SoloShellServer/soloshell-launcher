import { type ReactNode } from 'react';

import Spinner from './Spinner';

type Props = {
	children: ReactNode;
	onClick?: () => void;
	busy?: boolean;
	/** shown, but greyed and not clickable ("Verifying") */
	disabled?: boolean;
};

/** The big gold call to action under the panel: Play, Update, Install, Retry. */
const ActionButton = ({ children, onClick, busy, disabled }: Props) => (
	<button
		type="button"
		onClick={onClick}
		disabled={busy || disabled}
		aria-busy={busy || undefined}
		className="ss-action"
	>
		{busy && <Spinner size={22} strokeWidth={2.5} />}
		<span>{children}</span>
	</button>
);

export default ActionButton;
