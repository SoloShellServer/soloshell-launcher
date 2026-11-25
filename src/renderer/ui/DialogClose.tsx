import { X } from 'lucide-react';

/** The X in a dialog's corner. Out of the Tab order: Escape closes a dialog as well. */
const DialogClose = ({ onClose }: { onClose: () => void }) => (
	<button
		type="button"
		title="Close"
		aria-label="Close"
		tabIndex={-1}
		onClick={onClose}
		className="absolute right-2 top-2 flex cursor-pointer rounded-full p-1 text-muted transition-colors hocus:text-rage [&_*]:cursor-pointer"
	>
		<X size={16} />
	</button>
);

export default DialogClose;
