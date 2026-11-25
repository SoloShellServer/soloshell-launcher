import { type InputHTMLAttributes } from 'react';
import cls from 'classnames';

import Spinner from './Spinner';

type Props = Omit<
	InputHTMLAttributes<HTMLInputElement>,
	'type' | 'value' | 'onChange' | 'readOnly'
> & {
	value: string;
	onValueChange: (code: string) => void;
	/** read-only with a spinner while the code is checked */
	checking?: boolean;
	invalid?: boolean;
	/** the sixth digit */
	onComplete?: (code: string) => void;
};

const SLOTS = [0, 1, 2, 3, 4, 5];

/**
 * The 6-digit 2FA code as six small boxes, like the website's code input.
 * One real input lies
 * transparently over the boxes, so typing, pasting and Backspace work as in a
 * plain field and Tab stops once. Styles: .ss-otp in index.css.
 */
const OtpBoxes = ({
	value,
	onValueChange,
	checking,
	invalid,
	onComplete,
	...props
}: Props) => {
	const next = Math.min(value.length, 5);
	return (
		<div
			className={cls('ss-otp', {
				'is-checking': checking,
				'is-invalid': invalid
			})}
		>
			<input
				inputMode="numeric"
				autoComplete="one-time-code"
				maxLength={6}
				aria-label="6-digit code"
				{...props}
				type="text"
				value={value}
				readOnly={checking}
				aria-invalid={invalid || undefined}
				aria-busy={checking || undefined}
				onChange={e => {
					const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
					onValueChange(digits);
					if (digits.length === 6 && digits !== value) onComplete?.(digits);
				}}
			/>
			{SLOTS.map(i => (
				<span
					key={i}
					aria-hidden="true"
					className={cls('ss-otp-slot', {
						'is-filled': !!value[i],
						'is-next': i === next
					})}
				>
					{value[i] ?? ''}
				</span>
			))}
			{checking && (
				<Spinner size={20} className="ss-otp-spinner" />
			)}
		</div>
	);
};

export default OtpBoxes;
