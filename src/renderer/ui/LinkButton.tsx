import cls from 'classnames';
import { type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';

import Spinner from './Spinner';

type Props = {
	/** text beside the icon; without it `title` names the button */
	children?: ReactNode;
	icon?: LucideIcon;
	title?: string;
	onClick?: () => void;
	/** the button submits its form */
	submit?: boolean;
	busy?: boolean;
	disabled?: boolean;
	/** icon size in px */
	size?: number;
	/** -1 keeps it out of the Tab order (a dialog's X: Escape closes it anyway) */
	tabIndex?: number;
	className?: cls.Value;
};

/** A button that looks like text with an icon, lighting up in the accent colour on hover. */
const LinkButton = ({
	children,
	icon: Icon,
	title,
	onClick,
	submit,
	busy,
	disabled,
	size = 20,
	tabIndex,
	className
}: Props) => {
	const inert = !!busy || !!disabled;
	return (
		<button
			type={submit ? 'submit' : 'button'}
			title={title ?? (typeof children === 'string' ? children : undefined)}
			onClick={onClick}
			disabled={inert}
			tabIndex={inert ? -1 : tabIndex}
			className={cls(
				'flex items-center gap-2 border-0 p-2 [&_*]:cursor-[inherit]',
				inert ? 'pointer-events-none text-faint' : 'cursor-pointer transition-colors hocus:text-accent',
				className
			)}
		>
			{busy ? <Spinner size={size} strokeWidth={2} /> : Icon && <Icon size={size} />}
			{children !== undefined && (
				<span className="select-none tracking-wide text-inherit [font-size:inherit]">{children}</span>
			)}
		</button>
	);
};

export default LinkButton;
