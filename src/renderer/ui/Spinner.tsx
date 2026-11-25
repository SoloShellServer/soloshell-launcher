import cls from 'classnames';

type Props = {
	size?: number;
	strokeWidth?: number;
	className?: string;
};

/** A turning arc: something is on its way. Takes the text colour around it. */
const Spinner = ({ size = 24, strokeWidth = 2.5, className }: Props) => (
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		aria-hidden="true"
		className={cls('flex-none animate-spin', className)}
	>
		<circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity={0.25} strokeWidth={strokeWidth} />
		<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
	</svg>
);

export default Spinner;
