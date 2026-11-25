import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

import { safeStorage } from 'electron';
import fetch from 'node-fetch';
import fs from 'fs-extra';
import Logger from 'electron-log/main';

import Preferences from './preferences';
import StatusFeed from './statusFeed';
import { SERVER } from '~main/server';

/**
 * Signing in once for the auto-login (the server side is part of
 * the website's backend). The launcher keeps the website's session token encrypted by
 * Windows (safeStorage, DPAPI, bound to this Windows user); Play then asks for a one-time ticket
 * that the login screen of our client uses as the password.
 *
 * - unavailable: the server has the auto-login switched off, or was never reached. No sign-in shown.
 * - signedOut / signedIn: the account button in the top bar.
 *
 * Never log the password, the session or a ticket.
 */
export type AccountStatus =
	| { state: 'unavailable' }
	| { state: 'signedOut'; registerUrl: string; message?: string }
	| { state: 'signedIn'; username: string };

export type SignInResult =
	| { ok: true }
	| { twoFactor: true }
	| { error: string };

/** The website itself, for "Create an account" (/api/launcher lives on the site's own host). */
const REGISTER_URL = `${new URL(SERVER).origin}/register`;
const SESSION_FILE = path.join(Preferences.userDataDir, 'session.bin');

// realmd accepts a ticket only from the address it was issued to, and the 1.12 client reaches
// realmd over IPv4 only: so the launcher asks over IPv4 too (the server responds with 409 otherwise).
const ipv4Agents = {
	http: new http.Agent({ family: 4 }),
	https: new https.Agent({ family: 4 })
};
const ipv4 = (url: URL) =>
	url.protocol === 'https:' ? ipv4Agents.https : ipv4Agents.http;

/** What ends up in Config.wtf must not break its `SET name "value"` lines. */
const SAFE_NAME = /^[A-Za-z0-9]{1,16}$/;
const SAFE_TICKET = /^[A-Z2-7]{16}$/;

type Session = { token: string; username: string };

class AccountClass extends StatusFeed<AccountStatus> {
	#session?: Session;
	/** Between the password step and the code step of a two-factor sign-in. */
	#codeTicket?: string;

	constructor() {
		super({ state: 'unavailable' });
	}

	async #post(route: string, body?: unknown, token?: string) {
		const r = await fetch(`${SERVER}/auth/${route}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(token ? { authorization: `Bearer ${token}` } : {})
			},
			body: JSON.stringify(body ?? {}),
			agent: ipv4,
			timeout: 5000
		});
		const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
		return { status: r.status, json };
	}

	async #enabled() {
		try {
			const r = await fetch(`${SERVER}/auth/status`, { agent: ipv4, timeout: 3000 });
			if (!r.ok) return false;
			return ((await r.json()) as { enabled?: unknown }).enabled === true;
		} catch {
			return undefined; // not reached: keep what we know
		}
	}

	async #load(): Promise<Session | undefined> {
		try {
			if (!(await fs.exists(SESSION_FILE))) return undefined;
			// reads what launchers before 1.4.0 sealed with the synchronous safeStorage calls too
			const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
				await fs.readFile(SESSION_FILE)
			);
			const s = JSON.parse(result) as Partial<Session>;
			if (typeof s.token === 'string' && typeof s.username === 'string') {
				const session = { token: s.token, username: s.username };
				// the key that sealed it was replaced: sealed again with the current one
				if (shouldReEncrypt)
					await this.#seal(session).catch(e => Logger.warn('Could not seal the sign-in again', e));
				return session;
			}
		} catch (e) {
			// e.g. copied from another Windows user: that session is of no use here
			Logger.warn('Launcher sign-in could not be read, signed out', e);
		}
		await fs.remove(SESSION_FILE).catch(() => undefined);
		return undefined;
	}

	async #keep(session: Session) {
		this.#session = session;
		this.status = { state: 'signedIn', username: session.username };
		if (!(await safeStorage.isAsyncEncryptionAvailable())) {
			Logger.warn('No encryption available: the sign-in lasts until the launcher closes');
			return;
		}
		await this.#seal(session);
	}

	/** The sign-in into session.bin, sealed by Windows for this user (safeStorage, DPAPI). */
	async #seal(session: Session) {
		await fs.ensureDir(path.dirname(SESSION_FILE));
		await fs.writeFile(SESSION_FILE, await safeStorage.encryptStringAsync(JSON.stringify(session)));
	}

	async #forget(message?: string) {
		this.#session = undefined;
		this.#codeTicket = undefined;
		await fs.remove(SESSION_FILE).catch(() => undefined);
		this.status = { state: 'signedOut', registerUrl: REGISTER_URL, message };
	}

	/** At startup: the stored sign-in, and whether the server offers the auto-login at all. */
	async start() {
		this.#session = await this.#load();
		await this.refresh();
	}

	async refresh() {
		const enabled = await this.#enabled();
		if (enabled === false) {
			this.status = { state: 'unavailable' };
		} else if (this.#session) {
			this.status = { state: 'signedIn', username: this.#session.username };
		} else if (enabled) {
			this.status = { state: 'signedOut', registerUrl: REGISTER_URL };
		}
	}

	async #signIn(json: Record<string, unknown>, status: number): Promise<SignInResult> {
		const account = json.account as { username?: unknown } | undefined;
		if (
			status === 200 &&
			typeof json.session === 'string' &&
			typeof account?.username === 'string'
		) {
			this.#codeTicket = undefined;
			await this.#keep({ token: json.session, username: account.username });
			Logger.log(`Signed in as ${account.username}`);
			return { ok: true };
		}
		return {
			error:
				typeof json.message === 'string'
					? json.message
					: `Sign-in failed (HTTP ${status})`
		};
	}

	async signIn(username: string, password: string): Promise<SignInResult> {
		try {
			const { status, json } = await this.#post('login', { username, password });
			if (status === 200 && json.twoFactor === true && typeof json.ticket === 'string') {
				this.#codeTicket = json.ticket;
				return { twoFactor: true };
			}
			return await this.#signIn(json, status);
		} catch (e) {
			Logger.warn('Sign-in: server not reached', e);
			return { error: 'Could not reach the server. Try again later.' };
		}
	}

	async signInCode(code: string): Promise<SignInResult> {
		if (!this.#codeTicket)
			return { error: 'The sign-in took too long. Please enter your password again.' };
		try {
			const { status, json } = await this.#post('login/2fa', {
				ticket: this.#codeTicket,
				code
			});
			if (status === 401 && json.error === 'expired') this.#codeTicket = undefined;
			return await this.#signIn(json, status);
		} catch (e) {
			Logger.warn('Sign-in: server not reached', e);
			return { error: 'Could not reach the server. Try again later.' };
		}
	}

	async signOut() {
		Logger.log('Signed out');
		await this.#forget();
	}

	/**
	 * For Play: the account name and a one-time ticket for the login screen, or the name alone
	 * (the login screen then only fills it in), or nothing when nobody is signed in. Never throws:
	 * without a ticket the game simply starts with the normal login.
	 */
	async forPlay(withTicket = true): Promise<{ name: string; ticket?: string } | undefined> {
		const session = this.#session;
		if (!session || !SAFE_NAME.test(session.username)) return undefined;
		const name = session.username;
		// another window next to a running game: the name only (see the launcher router)
		if (!withTicket) return { name };
		try {
			const { status, json } = await this.#post('ticket', undefined, session.token);
			if (status === 200 && typeof json.ticket === 'string' && SAFE_TICKET.test(json.ticket))
				return { name, ticket: json.ticket };
			if (status === 401) {
				await this.#forget('Your sign-in has ended (was the password changed?). Please sign in again.');
				return { name };
			}
			Logger.warn(`No game-login ticket this time (HTTP ${status})`);
		} catch (e) {
			Logger.warn('No game-login ticket this time: server not reached', e);
		}
		return { name };
	}
}

const Account = new AccountClass();
export default Account;
