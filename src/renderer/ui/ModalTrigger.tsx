import cls from 'classnames';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Props = {
	/** what opens it: gets the function that opens the dialog */
	children: (open: () => void) => ReactElement;
	/** the dialog's content: gets the function that closes it */
	content: (close: () => void) => ReactElement;
	/** a click on the dimmed area around the dialog closes it */
	closeOnBackdrop?: boolean;
	/** the first field takes the focus at once (sign-in, git address) */
	autoFocus?: boolean;
	/**
	 * The <dialog> exists only while it is open. For long lists: the Addons tab has one per row,
	 * 500 or more, which would each keep an empty dialog in the page.
	 */
	lazy?: boolean;
	onClosed?: () => void;
};

/**
 * A button and the modal dialog it opens: a native <dialog> shown with showModal(), in a
 * portal on <body>, so Escape closes it and the page behind it stays out of reach.
 */
const ModalTrigger = ({ children, content, closeOnBackdrop, autoFocus, lazy, onClosed }: Props) => {
	const dialog = useRef<HTMLDialogElement>(null);
	const [opened, setOpened] = useState(false);
	const present = !lazy || opened;

	const reveal = useCallback(() => {
		const d = dialog.current;
		if (!d || d.open) return;
		d.showModal();
		// showModal focuses the first control; without autoFocus the dialog starts unfocused,
		// so no focus ring sits on the X or a switch
		if (!autoFocus) (document.activeElement as HTMLElement | null)?.blur();
	}, [autoFocus]);

	const open = useCallback(() => {
		setOpened(true);
		if (!lazy) reveal();
	}, [lazy, reveal]);
	// lazy: the dialog is mounted first and shown once it is in the page
	useEffect(() => {
		if (lazy && opened) reveal();
	}, [lazy, opened, reveal]);

	const close = useCallback(() => dialog.current?.close(), []);

	useEffect(() => {
		const d = dialog.current;
		if (!d) return;
		const closed = () => {
			setOpened(false);
			onClosed?.();
			// the button that opened it would otherwise keep a focus ring
			(document.activeElement as HTMLElement | null)?.blur();
		};
		d.addEventListener('close', closed);
		return () => d.removeEventListener('close', closed);
	}, [onClosed, present]);

	return (
		<>
			{present &&
				createPortal(
					<dialog
						ref={dialog}
						// the dialog fills the window; a click on itself is a click outside its content
						onClick={e => closeOnBackdrop && e.target === e.currentTarget && close()}
						// React passes events up through portals: a form in the dialog must not also
						// submit a form of the component that opened it
						onSubmit={e => e.stopPropagation()}
						className={cls(
							'h-full max-h-none w-full max-w-none items-center justify-center bg-[transparent] backdrop:backdrop-blur-md [&[open]]:flex'
						)}
					>
						{content(close)}
					</dialog>,
					document.body
				)}
			{children(open)}
		</>
	);
};

export default ModalTrigger;
