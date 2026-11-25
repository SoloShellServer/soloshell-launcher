// Signs what the launcher trusts from the update server, on the build PC only. The launcher (src/main/modules/
// signature.ts) takes the client manifest, the launcher update feed (latest.yml) and the graphics mod's offer only
// with an Ed25519 signature by one of the keys in src/main/modules/release-keys.json; the private keys never reach a
// server, so a server in someone else's hands cannot hand the players anything else.
//
//   node scripts/release-sign.mjs init              once: the main key (Windows DPAPI, this Windows user only) and
//                                                   the emergency key (a file for offline storage), public keys into
//                                                   release-keys.json
//   node scripts/release-sign.mjs sign <file>...    writes <file>.sig with the main key
//   node scripts/release-sign.mjs verify <file>...  checks <file>.sig against release-keys.json
//
// A signature file is JSON: {"v":1,"key":"<key id>","sig":"<base64 Ed25519 signature of the file's bytes>"}; the key
// id is the first 16 hex digits of the SHA-256 of the raw 32-byte public key.
//
// Where the keys are:
//   main       %USERPROFILE%\.soloshell-signing\release-key.dpapi (SOLOSHELL_SIGNING_DIR), sealed with DPAPI: only
//              this Windows user on this PC can open it. Lost with the PC - then the emergency key signs a launcher
//              that carries a new main key.
//   emergency  written once by `init` to the Desktop, to be moved to offline storage. SOLOSHELL_SIGNING_KEY_PEM=<file>
//              makes `sign` use it (or any other PEM key) instead of the main key.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KEYS_FILE = path.join(launcher, 'src', 'main', 'modules', 'release-keys.json');
const signingDir = () => process.env.SOLOSHELL_SIGNING_DIR ?? path.join(os.homedir(), '.soloshell-signing');
const mainKeyFile = () => path.join(signingDir(), 'release-key.dpapi');
const ENTROPY = 'soloshell-release-signing-v1';

const rawPublic = key =>
	Buffer.from(
		(key.type === 'public' ? key : crypto.createPublicKey(key)).export({ format: 'jwk' }).x,
		'base64url'
	);
export const keyId = raw => crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);

/** DPAPI through PowerShell; the secret goes through stdin, never the command line. */
const dpapi = (fn, base64) => {
	const script = [
		'Add-Type -AssemblyName System.Security',
		'$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
		`$extra = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')`,
		`$out = [Security.Cryptography.ProtectedData]::${fn}($in, $extra, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
		'[Console]::Out.Write([Convert]::ToBase64String($out))'
	].join('; ');
	return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
		input: base64,
		encoding: 'utf8',
		windowsHide: true
	}).trim();
};

let cachedKey;
/** The key `sign` uses: SOLOSHELL_SIGNING_KEY_PEM, else the DPAPI-sealed main key. */
const privateKey = () => {
	if (cachedKey) return cachedKey;
	const pem = process.env.SOLOSHELL_SIGNING_KEY_PEM;
	if (pem) return (cachedKey = crypto.createPrivateKey(fs.readFileSync(pem, 'utf8')));
	const file = mainKeyFile();
	if (!fs.existsSync(file))
		throw Error(`No signing key at ${file}: run "node launcher/scripts/release-sign.mjs init" once (build PC only)`);
	const der = Buffer.from(dpapi('Unprotect', fs.readFileSync(file, 'utf8')), 'base64');
	return (cachedKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
};

/** The public keys the launcher carries: [{ id, ed25519 (base64 of the raw key), role }]. */
export const publicKeys = () =>
	JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')).keys.map(k => ({
		...k,
		id: keyId(Buffer.from(k.ed25519, 'base64'))
	}));

/** The id of the key `sign` uses; throws when there is none or the launcher does not carry it. */
export const checkSigningKey = () => {
	const id = keyId(rawPublic(privateKey()));
	if (!publicKeys().some(k => k.id === id))
		throw Error(`The signing key ${id} is not one of the launcher's keys in ${KEYS_FILE}`);
	return id;
};

/** The text of a .sig file for these bytes. */
export const signBytes = data => {
	const id = checkSigningKey();
	return `${JSON.stringify({ v: 1, key: id, sig: crypto.sign(null, data, privateKey()).toString('base64') })}\n`;
};

const replace = (file, data) => {
	const tmp = `${file}.tmp-${process.pid}`;
	fs.writeFileSync(tmp, data);
	fs.renameSync(tmp, file);
};

/** Writes data to file and its signature beside it (each through a temporary file, signature right after). */
export const writeSigned = (file, data) => {
	const sig = signBytes(Buffer.from(data));
	replace(file, data);
	replace(`${file}.sig`, sig);
};

/** Signs a file that is already there. */
export const signFile = file => replace(`${file}.sig`, signBytes(fs.readFileSync(file)));

/** Why file's signature does not hold, or null when it does. */
export const signatureProblem = file => {
	const sigFile = `${file}.sig`;
	if (!fs.existsSync(file)) return `${file} is missing`;
	if (!fs.existsSync(sigFile)) return `${sigFile} is missing`;
	let sig;
	try {
		sig = JSON.parse(fs.readFileSync(sigFile, 'utf8'));
	} catch {
		return `${sigFile} is unreadable`;
	}
	const key = publicKeys().find(k => k.id === sig.key);
	if (!key) return `${sigFile} names the key ${sig.key}, which the launcher does not carry`;
	const pub = crypto.createPublicKey({
		key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(key.ed25519, 'base64').toString('base64url') },
		format: 'jwk'
	});
	return crypto.verify(null, fs.readFileSync(file), pub, Buffer.from(sig.sig ?? '', 'base64'))
		? null
		: `${sigFile} does not match ${path.basename(file)} (changed after signing?)`;
};

const init = () => {
	const file = mainKeyFile();
	if (fs.existsSync(file)) throw Error(`${file} already exists; init runs once`);
	if (fs.existsSync(KEYS_FILE) && JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')).keys?.length)
		throw Error(`${KEYS_FILE} already holds keys; init runs once`);
	const main = crypto.generateKeyPairSync('ed25519');
	const emergency = crypto.generateKeyPairSync('ed25519');
	const der = main.privateKey.export({ type: 'pkcs8', format: 'der' });
	fs.mkdirSync(signingDir(), { recursive: true });
	fs.writeFileSync(file, dpapi('Protect', der.toString('base64')));
	// the sealed key must open again before anything depends on it
	const back = Buffer.from(dpapi('Unprotect', fs.readFileSync(file, 'utf8')), 'base64');
	if (!back.equals(der)) throw Error('The sealed main key does not open again');

	const today = new Date().toISOString().slice(0, 10);
	const entry = (pair, role) => {
		const raw = rawPublic(pair.publicKey);
		return { id: keyId(raw), role, created: today, ed25519: raw.toString('base64') };
	};
	const keys = [entry(main, 'main'), entry(emergency, 'emergency')];
	fs.writeFileSync(
		KEYS_FILE,
		`${JSON.stringify(
			{
				about:
					'Public Ed25519 keys whose signatures the launcher accepts on the client manifest, the update feed and the graphics mod offer (scripts/release-sign.mjs).',
				keys
			},
			null,
			'\t'
		)}\n`
	);

	const note = path.join(os.homedir(), 'Desktop', 'SoloShell-emergency-signing-key.txt');
	fs.writeFileSync(
		note,
		[
			'SoloShell launcher - EMERGENCY signing key (Ed25519)',
			`Key id ${keys[1].id}, made ${today}.`,
			'',
			'Move this file to offline storage (a USB stick in a drawer, and/or a printout), then delete it from this PC.',
			'It is needed only when the main key is lost (PC gone) or leaked: then a launcher carrying a new main key is',
			'signed with this one. Use: SOLOSHELL_SIGNING_KEY_PEM=<this file> node launcher/scripts/release-sign.mjs sign ...',
			'Anyone holding this file can sign updates that every SoloShell launcher accepts.',
			'',
			emergency.privateKey.export({ type: 'pkcs8', format: 'pem' })
		].join('\r\n')
	);
	console.log(`main key ${keys[0].id} sealed in ${file}`);
	console.log(`emergency key ${keys[1].id} written to ${note} - move it offline`);
	console.log(`public keys in ${KEYS_FILE}`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [cmd, ...files] = process.argv.slice(2);
	try {
		if (cmd === 'init') init();
		else if (cmd === 'sign' && files.length)
			for (const f of files) {
				signFile(f);
				console.log(`signed ${f}`);
			}
		else if (cmd === 'verify' && files.length) {
			let bad = 0;
			for (const f of files) {
				const problem = signatureProblem(f);
				if (problem) bad++;
				console.log(problem ? `BAD  ${problem}` : `ok   ${f}`);
			}
			process.exit(bad ? 1 : 0);
		} else {
			console.error('usage: node scripts/release-sign.mjs init | sign <file>... | verify <file>...');
			process.exit(2);
		}
	} catch (e) {
		console.error(e instanceof Error ? e.message : e);
		process.exit(1);
	}
}
