import { useState } from 'react';
import { KeyRound, LogOut, User, UserCheck } from 'lucide-react';

import { type AccountStatus, type SignInResult } from '~main/types';
import { api } from '~renderer/api';
import { withCheckPause } from '~renderer/utils/checkPause';

import DialogClose from '~renderer/ui/DialogClose';
import ModalTrigger from '~renderer/ui/ModalTrigger';
import Spinner from '~renderer/ui/Spinner';
import OtpBoxes from '~renderer/ui/OtpBoxes';

// Tab goes through the fields and then to the main button: the
// footer's other buttons stay out of it (Escape closes the dialog).
const NO_TAB = -1;

/** The website's sign-in, for the auto-login (main/modules/account.ts). */
const SignInDialog = ({
	close,
	message,
	registerUrl
}: {
	close: () => void;
	message?: string;
	registerUrl: string;
}) => {
	const [step, setStep] = useState<'password' | 'code'>('password');
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [code, setCode] = useState('');
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string>();

	const signIn = api.account.signIn.useMutation();
	const signInCode = api.account.signInCode.useMutation();
	const openLink = api.app.openLink.useMutation();

	const done = (r: SignInResult) => {
		if ('ok' in r) return close();
		if ('twoFactor' in r) {
			setPassword('');
			setError(undefined);
			return setStep('code');
		}
		setCode('');
		setError(r.error);
	};
	const sendCode = async (c: string) => {
		setError(undefined);
		setChecking(true);
		try {
			done(await withCheckPause(signInCode.mutateAsync(c)));
		} finally {
			setChecking(false);
		}
	};

	return (
		<form
			className="ss-dialog !w-[420px] !gap-3 !p-4"
			onSubmit={async e => {
				e.preventDefault();
				if (signIn.isLoading || checking) return;
				if (step === 'code') return sendCode(code);
				setError(undefined);
				done(await signIn.mutateAsync({ username: username.trim(), password }));
			}}
		>
			<DialogClose onClose={close} />
			<h3 className="text-accent">Sign in</h3>
			<p className="s1 text-muted">
				{step === 'password'
					? 'With your game account. Play then logs you in by itself and takes you straight to your characters.'
					: 'Enter the 6-digit code from your authenticator app.'}
			</p>
			{message && step === 'password' && (
				<div className="ss-callout is-progress">
					<p>{message}</p>
				</div>
			)}

			{step === 'password' ? (
				<>
					<label className="ss-field is-square">
						<User size={16} />
						<input
							autoFocus
							value={username}
							maxLength={16}
							placeholder="Account name"
							autoComplete="username"
							spellCheck={false}
							onChange={e => setUsername(e.target.value)}
						/>
					</label>
					<label className="ss-field is-square">
						<KeyRound size={16} />
						<input
							type="password"
							value={password}
							maxLength={16}
							placeholder="Password"
							autoComplete="current-password"
							onChange={e => setPassword(e.target.value)}
						/>
					</label>
				</>
			) : (
				// the sixth digit sends the code, as on the website; centred, and
				// Cancel is the only way out (no Back)
				<div className="flex justify-center">
					<OtpBoxes
						autoFocus
						value={code}
						onValueChange={setCode}
						checking={checking}
						invalid={!!error}
						onComplete={c => void sendCode(c)}
					/>
				</div>
			)}

			<p
				className={
					's1 min-h-[20px] text-rage' + (step === 'code' ? ' text-center' : '')
				}
			>
				{error}
			</p>

			<div className="-mx-4 -mb-4 flex items-center gap-2 border-t border-line px-4 py-3">
				{step === 'password' && (
					<button
						type="button"
						tabIndex={NO_TAB}
						className="ss-btn ss-btn-quiet mr-auto"
						onClick={() => openLink.mutate(registerUrl)}
					>
						Create an account
					</button>
				)}
				<button
					type="button"
					tabIndex={NO_TAB}
					className={'ss-btn ss-btn-quiet' + (step === 'code' ? ' ml-auto' : '')}
					onClick={close}
				>
					Cancel
				</button>
				{step === 'password' && (
					<button
						type="submit"
						className="ss-btn ss-btn-primary"
						disabled={signIn.isLoading || !username.trim() || !password}
					>
						{signIn.isLoading && <Spinner size={14} />}
						Sign in
					</button>
				)}
			</div>
		</form>
	);
};

const SignedInDialog = ({
	close,
	username
}: {
	close: () => void;
	username: string;
}) => {
	const signOut = api.account.signOut.useMutation();
	return (
		<div className="ss-dialog !w-[400px] !gap-3 !p-4">
			<DialogClose onClose={close} />
			<h3 className="text-accent">{username}</h3>
			<p className="s1 text-muted">
				Signed in. Play logs you into the game by itself and takes you straight
				to your characters. The sign-in lasts 30 days, or until your password
				or two-factor setting changes.
			</p>
			<div className="-mx-4 -mb-4 mt-1 flex items-center justify-end gap-2 border-t border-line px-4 py-3">
				<button
					type="button"
					tabIndex={NO_TAB}
					className="ss-btn ss-btn-quiet"
					onClick={close}
				>
					Close
				</button>
				<button
					type="button"
					className="ss-btn ss-btn-danger"
					disabled={signOut.isLoading}
					onClick={async () => {
						await signOut.mutateAsync();
						close();
					}}
				>
					<LogOut size={14} />
					Sign out
				</button>
			</div>
		</div>
	);
};

/**
 * Right above Play, so it reads as "Play either logs you in by itself or shows
 * the normal login": "Sign in for auto-login",
 * or the signed-in account. Hidden while the server does not offer the
 * auto-login (LAUNCHER_AUTOLOGIN on the website backend).
 */
const AccountButton = () => {
	const [status, setStatus] = useState<AccountStatus>({ state: 'unavailable' });
	api.account.observe.useSubscription(undefined, { onData: setStatus });
	// Which dialog opened stays fixed until it closes: main reports "signed in"
	// while the code's check pause is still running, and switching then showed
	// the signed-in dialog for half a second instead of the spinner.
	// Likewise Sign out must not flash the sign-in dialog.
	const [openedAs, setOpenedAs] = useState<string | null>(null);

	if (status.state === 'unavailable') return null;
	const signedIn = status.state === 'signedIn';
	const ended = status.state === 'signedOut' && !!status.message;
	const Icon = signedIn ? UserCheck : User;

	return (
		<ModalTrigger
			lazy
			autoFocus
			content={close =>
				openedAs !== null ? (
					<SignedInDialog close={close} username={openedAs} />
				) : (
					<SignInDialog
						close={close}
						message={status.state === 'signedOut' ? status.message : undefined}
						registerUrl={status.state === 'signedOut' ? status.registerUrl : ''}
					/>
				)
			}
		>
			{open => (
				<button
					type="button"
					onClick={() => {
						setOpenedAs(status.state === 'signedIn' ? status.username : null);
						open();
					}}
					title={
						signedIn
							? 'Play logs you into the game by itself. Click to sign out.'
							: 'Sign in once, and Play logs you into the game by itself. Without it, Play shows the normal login.'
					}
					className={
						'flex cursor-pointer items-center gap-[6px] whitespace-nowrap rounded-full px-2 py-[2px] transition-colors hover:text-accent [&_*]:cursor-pointer [&_*]:text-inherit ' +
						(ended ? 'text-progress' : signedIn ? 'text-live' : 'text-muted')
					}
				>
					<Icon size={14} />
					<span className="text-[13px] font-semibold leading-[18px]">
						{signedIn
							? `Auto-login as ${status.username}`
							: ended
							? 'Sign in again for auto-login'
							: 'Sign in for auto-login'}
					</span>
				</button>
			)}
		</ModalTrigger>
	);
};

export default AccountButton;
