// Packs the public launcher (npm run dist:public runs electron-vite --mode public first):
//   dist-public/  instead of dist/, so a local development launcher and the public one never mix,
//   and app-update.yml with the public update URL (selfUpdate.ts sets the same one at run time).
// Refuses to pack when out/ does not hold the public build (a local build ran in between).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'electron-builder';

import { bundleServer, isPublicServer } from './bundle-server.mjs';
import { packSource } from './pack-source.mjs';

const launcher = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(launcher);

// The graphics mod (resources/gfx, src/main/modules/gfxCore.ts) has been in local development builds
// since 1.2.13 and not released for the public launcher: a public package is only made with it
// when the command line asks for it.
if (fs.existsSync(path.join(launcher, 'resources', 'gfx')) && !process.argv.includes('--with-gfx')) {
	console.error('resources/gfx holds the graphics mod, which is not released for the public launcher: move the folder away for this build, or pass --with-gfx once it is released');
	process.exit(1);
}

const main = fs.readFileSync(path.join(launcher, 'out', 'main', 'index.js'), 'utf8');
const server = bundleServer(main);
if (!isPublicServer(server)) {
	console.error(`out/main holds server ${server ?? '(none)'}, not the public one - run npm run dist:public`);
	process.exit(1);
}

// The source code of exactly this build goes beside it, for the download page (pack-source.mjs).
// It comes first: when its check finds something that must not be published, nothing is packed.
// Not in an unpacked source package (no source-release/ here): that build publishes nothing, and the
// check's private words, the name of whoever builds it, can be any word of the code.
if (fs.existsSync(path.join(launcher, 'source-release'))) {
	let source;
	try {
		source = packSource({ root: launcher, outDir: path.join(launcher, 'dist-public') });
	} catch (e) {
		console.error(e instanceof Error ? e.message : e);
		process.exit(1);
	}
	console.log(`source ${path.basename(source.zip)}: ${source.files} files, sha256 ${source.sha256}`);
}

// electron-builder still reads electron-builder.yml and lays these over it. `publish` must be one
// object: it is assigned onto the yml's first entry (an array there fails the schema check).
await build({
	config: {
		directories: { output: 'dist-public' },
		publish: { provider: 'generic', url: `${server}/update` }
	}
});
console.log(`public launcher packed for ${server} -> dist-public`);
