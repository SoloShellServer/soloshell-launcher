// Copies the built launcher (npm run dist) into the website's download folder:
//   npm run publish:website     the local development launcher (http://127.0.0.1) -> downloads/launcher
//   npm run publish:public      the public one (npm run dist:public, https) -> downloads/launcher-public,
//                               which only the release bundle takes (website/scripts/pack-release.mjs);
//                               the local backend never offers it as an update
// Each checks which server the packed app.asar talks to and refuses the wrong one.
//
// The downloads carry their version in the name, and only that name: no copies under the fixed names from
// before (as of 2026-11-22: not needed; a publish removes them from the folder, and the deploy from the
// server).
//   soloshell-launcher-portable-<v>.exe     portable: /api/launcher/download/ (site's /play), the portable
//                                           feed names it (portable.json), the client zip carries it
//   soloshell-launcher-setup-<v>.exe        the installer (site's /play and the update), plus its .blockmap:
//   latest.yml                              the installed launcher's auto-update feed at
//                                           /api/launcher/update/ (electron-updater)
//   latest.yml.sig                          its signature (release-sign.mjs, made here with this PC's
//                                           key): launchers 1.4.0 and later install an update only when it
//                                           is the installer the signed feed names
//   checksums.json                          size and SHA-256 of each exe and zip above, for the site's
//                                           /play; the server reads them instead of hashing the files
//   portable.json, portable.json.sig        the portable launcher's own feed (as of 1.4.1): version, the
//                                           portable exe's name, size, SHA-1 and SHA-512, signed here;
//                                           a portable launcher fetches and swaps in only that exe
//   soloshell-launcher-source-<v>.zip       the source of that version (pack-source.mjs), linked
//                                           on the site's /play (SoloLauncher-<v>-source.zip up to 1.4.2)
//
// Older versioned installers and blockmaps stay (the newest KEEP): an installed launcher needs
// the blockmap of ITS version to download only the changed blocks of the new one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isLocalServer, isPublicServer, packedServer, strayEntries } from './bundle-server.mjs';
import { packSource } from './pack-source.mjs';
import { signFile } from './release-sign.mjs';

const KEEP = 3;

const PUBLIC = process.argv.includes('--public');
const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(launcher, PUBLIC ? 'dist-public' : 'dist');
const target = path.resolve(launcher, PUBLIC ? '../website/downloads/launcher-public' : '../website/downloads/launcher');
const { version } = JSON.parse(fs.readFileSync(path.join(launcher, 'package.json'), 'utf8'));
const setup = `soloshell-launcher-setup-${version}.exe`;
const portable = `soloshell-launcher-portable-${version}.exe`;
const sourceZip = `soloshell-launcher-source-${version}.zip`;

// The source code of this version, which the site's /play links (pack-source.mjs). The public
// build packs it itself. The local one takes the public build's package of the same version - every
// time, so a rebuilt version never keeps an older package - or, without one, packs it now from this
// folder, so /play on this PC shows it as soloshell.st does.
const fromPublic = path.join(launcher, 'dist-public', sourceZip);
if (!PUBLIC && fs.existsSync(path.join(dist, setup)) && (fs.existsSync(fromPublic) || !fs.existsSync(path.join(dist, sourceZip)))) {
	try {
		if (fs.existsSync(fromPublic)) fs.copyFileSync(fromPublic, path.join(dist, sourceZip));
		else packSource({ root: launcher, outDir: dist });
	} catch (e) {
		console.error(e instanceof Error ? e.message : e);
		process.exit(1);
	}
}

// [source in dist, name in the website], latest.yml last: a launcher must never see a version
// whose installer is not there yet.
const copies = [
	[portable, portable],
	[setup, setup],
	[`${setup}.blockmap`, `${setup}.blockmap`],
	[sourceZip, sourceZip],
	['portable.json', 'portable.json'],
	['portable.json.sig', 'portable.json.sig'],
	['latest.yml', 'latest.yml'],
	['latest.yml.sig', 'latest.yml.sig']
];

// the feeds are signed now: the dist's own latest.yml, and portable.json written from the dist's
// own portable exe (nothing else is ever signed for them)
try {
	if (fs.existsSync(path.join(dist, 'latest.yml'))) signFile(path.join(dist, 'latest.yml'));
	const exe = path.join(dist, portable);
	if (fs.existsSync(exe)) {
		const sum = (algorithm, encoding) => crypto.createHash(algorithm).update(fs.readFileSync(exe)).digest(encoding);
		const offer = {
			version,
			// where launchers fetch it: /update/<name>
			name: portable,
			size: fs.statSync(exe).size,
			sha1: sum('sha1', 'hex').toUpperCase(),
			sha512: sum('sha512', 'base64')
		};
		fs.writeFileSync(path.join(dist, 'portable.json'), `${JSON.stringify(offer, null, 1)}\n`);
		signFile(path.join(dist, 'portable.json'));
	}
} catch (e) {
	console.error(`latest.yml could not be signed, nothing copied: ${e instanceof Error ? e.message : e}`);
	process.exit(1);
}

for (const [from] of copies) {
	if (!fs.existsSync(path.join(dist, from))) {
		console.error(`missing ${path.basename(dist)}/${from} - run npm run ${PUBLIC ? 'dist:public' : 'dist'} first (package.json says ${version})`);
		process.exit(1);
	}
}
const appAsar = path.join(dist, 'win-unpacked', 'resources', 'app.asar');
const stray = strayEntries(appAsar);
if (stray.length) {
	console.error(`app.asar carries ${stray.join(', ')} besides the app: exclude it in electron-builder.yml, nothing copied`);
	process.exit(1);
}
const server = packedServer(appAsar);
if (PUBLIC ? !isPublicServer(server) : !isLocalServer(server)) {
	console.error(`dist${PUBLIC ? '-public' : ''} talks to ${server ?? '(none)'}: not a ${PUBLIC ? 'public (https)' : 'local'} launcher, nothing copied`);
	process.exit(1);
}
console.log(`${PUBLIC ? 'public' : 'local'} launcher for ${server}`);
fs.mkdirSync(target, { recursive: true });
for (const [from, to] of copies) {
	fs.copyFileSync(path.join(dist, from), path.join(target, to));
	console.log(`${to.padEnd(44)} ${(fs.statSync(path.join(dist, from)).size / 1048576).toFixed(1)} MB`);
}

// The SHA-256 of the downloads just copied, for the site's /play (website/server/launcher: downloads.json):
// worked out here once, so the server never reads the ~100 MB exes itself. It did on the first visit after
// every start or deploy, and the source code link and the checksums waited for it. Name -> size, SHA-256.
const checksums = {};
const sumOf = new Map();
for (const [from, to] of copies) {
	if (!/\.(exe|zip)$/i.test(to)) continue;
	if (!sumOf.has(from))
		sumOf.set(from, crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, from))).digest('hex'));
	checksums[to] = { size: fs.statSync(path.join(target, to)).size, sha256: sumOf.get(from) };
}
const sumsFile = path.join(target, 'checksums.json');
fs.writeFileSync(`${sumsFile}.tmp`, `${JSON.stringify(checksums, null, 1)}\n`);
fs.renameSync(`${sumsFile}.tmp`, sumsFile);
console.log(`${'checksums.json'.padEnd(44)} ${Object.keys(checksums).length} files`);

// prune versioned installers and portables beyond the newest KEEP (by version, numerically)
const versionOf = (n) => /^soloshell-launcher-(?:setup|portable)-(\d+(?:\.\d+)*)\.exe$/.exec(n)?.[1];
const cmp = (a, b) => {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
	return 0;
};
const versions = [...new Set(fs.readdirSync(target).map(versionOf).filter(Boolean))].sort(cmp);
for (const v of versions.slice(KEEP)) {
	for (const n of [`soloshell-launcher-setup-${v}.exe`, `soloshell-launcher-setup-${v}.exe.blockmap`, `soloshell-launcher-portable-${v}.exe`]) {
		fs.rmSync(path.join(target, n), { force: true });
	}
	console.log(`pruned ${v}`);
}
// source packages beyond the newest KEEP, under either name (the site links the one for latest.yml's version)
const sourceOf = (n) => {
	const m = /^(?:soloshell-launcher-source-(\d+(?:\.\d+)*)|SoloLauncher-(\d+(?:\.\d+)*)-source)\.zip$/.exec(n);
	return m ? (m[1] ?? m[2]) : undefined;
};
for (const v of [...new Set(fs.readdirSync(target).map(sourceOf).filter(Boolean))].sort(cmp).slice(KEEP)) {
	for (const n of [`soloshell-launcher-source-${v}.zip`, `SoloLauncher-${v}-source.zip`]) fs.rmSync(path.join(target, n), { force: true });
	console.log(`pruned source ${v}`);
}
// the copies under the fixed names from before (up to 1.4.2), source packages under their old name
// (SoloLauncher-<v>-source.zip), and the unversioned blockmap of builds before 1.1.2
const oldNames = fs.readdirSync(target).filter((n) => /^SoloLauncher-\d+(?:\.\d+)*-source\.zip$/.test(n));
for (const n of ['SoloLauncher.exe', 'soloshell-launcher.exe', 'soloshell-launcher-setup.exe', 'soloshell-launcher-setup.exe.blockmap', ...oldNames]) {
	if (!fs.existsSync(path.join(target, n))) continue;
	fs.rmSync(path.join(target, n), { force: true });
	console.log(`removed ${n} (no copies under fixed names any more)`);
}
console.log(`published ${version} -> ${target}`);
