// Packs the launcher's source code for publication: dist-public/soloshell-launcher-source-<version>.zip
// (SoloLauncher-<version>-source.zip up to 1.4.2).
// pack-public.mjs runs it before it packs the public launcher, so a download and its source
// always come from one state of this folder.
//
// Only what is listed below goes in: the app's source, its build configuration, build.bat (the build
// in one double-click), the module tests, and README, LICENSE and THIRD-PARTY-NOTICES from
// source-release/. Before zipping, every file is
// searched for what must not be published: the name and home folder of the Windows user who
// builds, the words in source-release/private-words.txt and the patterns in
// source-release/private-patterns.txt (both local only, never packed), internal notes, letters
// outside ASCII, private keys and network addresses other than this computer. One hit and there
// is no zip.
//
//   node scripts/pack-source.mjs
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FILES = [
	'package.json',
	'package-lock.json',
	'electron-builder.yml',
	'electron.vite.config.ts',
	'tailwind.config.ts',
	'postcss.config.cjs',
	'tsconfig.json',
	'tsconfig.node.json',
	'tsconfig.web.json',
	'tsconfig.paths.json',
	'.eslintrc.cjs',
	'.gitignore',
	'.env.example',
	'.env.public',
	'build.bat'
];
const DIRS = ['src', 'build'];
// scripts/ holds more (the off-screen UI tests, art tools); only these are part of the package
const SCRIPTS = /^(test-[\w-]+|fake-pack-host|hold-open|bundle-server|pack-public|pack-source|publish-website|release-sign)\.mjs$/;
const DOCS = [
	['source-release/README.md', 'README.md'],
	['source-release/LICENSE', 'LICENSE'],
	['source-release/THIRD-PARTY-NOTICES.md', 'THIRD-PARTY-NOTICES.md']
];
const TEXT = /\.(ts|tsx|mjs|cjs|js|json|ya?ml|css|html|md|txt|svg|bat)$|^(LICENSE|\.gitignore|\.env\.\w+)$/i;

const walk = dir =>
	fs
		.readdirSync(dir, { withFileTypes: true })
		.flatMap(d => (d.name.startsWith('.') ? [] : d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));

/** What goes into the package: [file on disk, path in the zip]. */
export function sourceFiles(root = launcher) {
	const list = FILES.map(f => [path.join(root, f), f]);
	for (const dir of DIRS)
		for (const abs of walk(path.join(root, dir))) list.push([abs, path.relative(root, abs).split(path.sep).join('/')]);
	for (const name of fs.readdirSync(path.join(root, 'scripts')).sort())
		if (SCRIPTS.test(name)) list.push([path.join(root, 'scripts', name), `scripts/${name}`]);
	// in an unpacked source package the three are already at the top
	const packaged = !fs.existsSync(path.join(root, 'source-release'));
	for (const [from, to] of DOCS) list.push([path.join(root, packaged ? to : from), to]);
	return list;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The builder's name and home folder, and the local list of words that never go out. */
function privateWords(root) {
	const words = new Set(os.userInfo().username.split(/[\s._-]+/).filter(w => w.length >= 3));
	words.add(os.homedir());
	words.add(os.homedir().split(path.sep).join('/'));
	const list = path.join(root, 'source-release', 'private-words.txt');
	if (fs.existsSync(list))
		for (const line of fs.readFileSync(list, 'utf8').split(/\r?\n/)) {
			const word = line.trim();
			if (word && !word.startsWith('#')) words.add(word);
		}
	return [...words];
}

/** The local list of patterns that never go out: one regular expression per line, matched case-insensitively. */
function privatePatterns(root) {
	const list = path.join(root, 'source-release', 'private-patterns.txt');
	if (!fs.existsSync(list)) return [];
	return fs
		.readFileSync(list, 'utf8')
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(line => line && !line.startsWith('#'))
		.map(line => new RegExp(line, 'iu'));
}

const INTERNAL = [
	[/\(owner\b|\bowner,\s*\d{4}|\bthe owner\b|\bowner's\b/i, 'an internal note'],
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
	// code and docs are plain ASCII text; typographic punctuation such as an ellipsis is fine
	[/(?=[^\x00-\x7f])\p{L}/u, 'a letter outside ASCII']
];
// four numbers that are not part of a longer dotted chain (SVG paths, version strings)
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\.?\d)/g;
const OCTET = /^(0|[1-9]\d{0,2})$/;

/** A network address other than this computer, or null. */
const foreignAddress = text => {
	for (const m of text.matchAll(IPV4)) {
		const parts = m.slice(1, 5);
		const octets = parts.map(Number);
		if (!parts.every(p => OCTET.test(p)) || octets.some(n => n > 255)) continue;
		if (octets[0] === 127 || octets.every(n => n === 0)) continue;
		return m[0];
	}
	return null;
};

/** Everything in the files that must not be published; empty = fine. */
export function guard(files, root = launcher) {
	const words = privateWords(root).map(w => [w, new RegExp(escape(w), 'i')]);
	const patterns = privatePatterns(root);
	const hits = [];
	for (const [abs, rel] of files) {
		const isText = TEXT.test(path.basename(rel));
		const content = fs.readFileSync(abs).toString(isText ? 'utf8' : 'latin1');
		for (const [word, re] of words) if (re.test(content)) hits.push(`${rel}: private word "${word}"`);
		// this script holds the patterns themselves
		if (!isText || rel === 'scripts/pack-source.mjs') continue;
		for (const [re, what] of INTERNAL) {
			const m = re.exec(content);
			if (m) hits.push(`${rel}: ${what} ("${m[0].trim()}")`);
		}
		for (const re of patterns) {
			const m = re.exec(content);
			if (m) hits.push(`${rel}: a private pattern ("${m[0].trim()}")`);
		}
		const address = foreignAddress(content);
		if (address) hits.push(`${rel}: network address ${address}`);
	}
	return hits;
}

/** Checks and zips the package; throws with the reason when it must not go out. */
export function packSource({ root = launcher, outDir = path.join(root, 'dist-public') } = {}) {
	const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
	const files = sourceFiles(root);
	const missing = files.filter(([abs]) => !fs.existsSync(abs)).map(([, rel]) => rel);
	if (missing.length) throw new Error(`missing for the source package: ${missing.join(', ')}`);
	const hits = guard(files, root);
	if (hits.length) throw new Error(`no source package, it would carry:\n  ${hits.join('\n  ')}`);

	const stage = path.join(outDir, 'source');
	const top = `soloshell-launcher-${version}`;
	fs.rmSync(stage, { recursive: true, force: true });
	for (const [abs, rel] of files) {
		const to = path.join(stage, top, rel);
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.copyFileSync(abs, to);
	}
	const zip = path.join(outDir, `soloshell-launcher-source-${version}.zip`);
	fs.rmSync(zip, { force: true });
	const { path7za } = createRequire(path.join(root, 'package.json'))('7zip-bin');
	const r = spawnSync(path7za, ['a', '-tzip', '-mx=9', '-bd', '-bso0', '-bsp0', zip, top], { cwd: stage, stdio: 'inherit' });
	fs.rmSync(stage, { recursive: true, force: true });
	if (r.status !== 0) throw new Error(`7za could not write ${zip} (exit ${r.status})`);
	const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
	return { zip, version, files: files.length, size: fs.statSync(zip).size, sha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const r = packSource();
		console.log(`source package ${path.basename(r.zip)}: ${r.files} files, ${Math.round(r.size / 1024)} KB, sha256 ${r.sha256}`);
	} catch (e) {
		console.error(e instanceof Error ? e.message : e);
		process.exit(1);
	}
}
