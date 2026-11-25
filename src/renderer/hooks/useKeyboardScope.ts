import { useEffect } from 'react';

/** Where the keyboard is the player's: text fields, and everything inside an open dialog. */
const takesKeys = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target.closest('dialog') !== null);

/**
 * The launcher is used with the mouse, like a game's own window: outside text fields and dialogs
 * the keyboard does nothing, and nothing takes the focus. Space or Enter cannot press a button
 * that happened to keep the focus after a click, and no focus ring hangs around. Inside a dialog
 * Tab goes from field to field and Enter or Space press its button.
 */
const useKeyboardScope = () => {
	useEffect(() => {
		const swallowKey = (e: KeyboardEvent) => {
			if (!takesKeys(e.target)) e.preventDefault();
		};
		const refuseFocus = (e: FocusEvent) => {
			if (takesKeys(e.target)) return;
			if (e.target instanceof HTMLElement) e.target.blur();
		};
		const options = { capture: true };
		window.addEventListener('keydown', swallowKey, options);
		window.addEventListener('keyup', swallowKey, options);
		window.addEventListener('focusin', refuseFocus, options);
		return () => {
			window.removeEventListener('keydown', swallowKey, options);
			window.removeEventListener('keyup', swallowKey, options);
			window.removeEventListener('focusin', refuseFocus, options);
		};
	}, []);
};

export default useKeyboardScope;
