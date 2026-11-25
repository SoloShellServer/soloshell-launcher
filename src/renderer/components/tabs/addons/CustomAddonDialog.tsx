import { Check, Link2, X } from 'lucide-react';
import { useState } from 'react';

import { api } from '~renderer/api';
import useSettled from '~renderer/hooks/useSettled';
import DialogClose from '~renderer/ui/DialogClose';
import Spinner from '~renderer/ui/Spinner';

/** An addon from any public git repository, by its address. */
const CustomAddonDialog = ({ onClose }: { onClose: () => void }) => {
	const [address, setAddress] = useState('');
	const typed = address.trim();
	// the server is asked once typing pauses for half a second
	const asked = useSettled(typed, 500);
	const lookup = api.addons.checkGitUrl.useQuery(asked, { enabled: !!asked });
	const install = api.addons.install.useMutation();

	const checking = !!typed && (lookup.isFetching || typed !== asked);
	const found = !checking && asked ? lookup.data ?? undefined : undefined;
	const take = () => {
		if (!found) return;
		void install.mutateAsync(found);
		setAddress('');
		onClose();
	};

	return (
		<div className="ss-dialog !w-[480px] !gap-3 !p-4">
			<DialogClose onClose={onClose} />
			<h3 className="text-accent">Add from git</h3>
			<p className="s1 text-muted">
				Paste the address of a public git repository. The launcher copies it into your AddOns folder
				and keeps it up to date from there.
			</p>

			<label className="ss-field is-square">
				<Link2 size={16} />
				<input
					value={address}
					placeholder="https://github.com/author/AddonName"
					spellCheck={false}
					onChange={e => setAddress(e.target.value)}
					onKeyDown={e => e.key === 'Enter' && take()}
				/>
				{checking ? (
					<Spinner size={16} />
				) : found ? (
					<Check size={16} className="!text-live" />
				) : typed ? (
					<X size={16} className="!text-rage" />
				) : null}
			</label>

			<p className="s1 min-h-[20px] text-muted">
				{checking
					? 'Checking the address…'
					: found
					? `Found ${found.folder}: it goes to Interface\\AddOns\\${found.folder}.`
					: typed
					? 'No git repository at this address.'
					: ''}
			</p>

			{found?.preview && (
				<img
					src={found.preview}
					alt=""
					className="max-h-[150px] w-full rounded-[10px] border border-line object-cover"
				/>
			)}

			<div className="-mx-4 -mb-4 mt-1 flex items-center justify-end gap-2 border-t border-line px-4 py-3">
				{/* Tab goes from the field to Install; Escape closes the dialog */}
				<button type="button" tabIndex={-1} className="ss-btn ss-btn-quiet" onClick={onClose}>
					Cancel
				</button>
				<button type="button" className="ss-btn ss-btn-primary" disabled={!found} onClick={take}>
					Install
				</button>
			</div>
		</div>
	);
};

export default CustomAddonDialog;
