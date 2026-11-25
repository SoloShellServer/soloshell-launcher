/* eslint-disable import/no-named-as-default-member */
// Our own changes to an addon of the git catalog: repository -> patch -> the
// client's folder (first case: pfQuest without its
// "[Translate]" and "[?]" links).
//
// The catalog entry carries the patch, a unified diff as `git diff` writes it
// (website/server/launcher/patches/<name>.patch). After every clone and pull
// the patched files are written over the repository's own. isomorphic-git has
// no `git apply`, so the few lines of it needed are here.
//
// Always from the commit, never from the work tree: the patched content is
// made from the files as HEAD has them, so a second run, a changed patch or a
// CRLF checkout all end at the same bytes.
//
// What was written is noted in .git/soloshell-patch.json (inside .git: no
// status sees it, WoW does not load it):
//   patch    the patch's SHA-1 - another one in the catalog means "patch again"
//   commit   the commit it was made from
//   applied  false: the patch did not fit that commit, the files are the
//            repository's own (not tried again until the patch or commit changes)
//   files    path -> SHA-1 of what was written. A changed file with exactly
//            that content is ours and not a "local change"; anything else in it is
//            the player's and keeps the addon from being updated, as before.
import crypto from 'node:crypto';
import path from 'node:path';

import git from 'isomorphic-git';
import fs from 'fs-extra';

/** The patch does not fit the files it is meant for (or is not one we can read). */
export class PatchError extends Error {}

type HunkLine = { op: ' ' | '-' | '+'; text: string; noEol: boolean };
type Hunk = { oldStart: number; lines: HunkLine[] };
export type FilePatch = { path: string; hunks: Hunk[] };

/** [file, HEAD, WORKDIR, STAGE] as git.statusMatrix gives it */
export type StatusRow = [string, number, number, number];

export type PatchMarker = {
	patch: string;
	commit: string;
	applied: boolean;
	files: { [path: string]: string };
};

const UNSUPPORTED =
	/^(new file mode|deleted file mode|rename from|rename to|copy from|copy to|Binary files |GIT binary patch)/;

/**
 * Reads a unified diff. Text before the first file is a comment. Only changes
 * to files the repository has: no new, deleted, renamed or binary files -
 * whatever the patch names is read from the commit first, so nothing outside
 * the addon's tracked files can ever be written.
 */
export const parsePatch = (text: string): FilePatch[] => {
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	const files: FilePatch[] = [];
	let file: FilePatch | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (UNSUPPORTED.test(line))
			throw new PatchError(
				`the patch may only change existing text files ("${line}")`
			);
		if (line.startsWith('--- ')) {
			const to = /^\+\+\+ (?:b\/)?([^\t]+)/.exec(lines[i + 1] ?? '')?.[1];
			if (!to || to === '/dev/null' || line.startsWith('--- /dev/null'))
				throw new PatchError(
					`the patch may only change existing text files ("${line}")`
				);
			file = { path: to, hunks: [] };
			files.push(file);
			i++;
			continue;
		}
		const head = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
		if (!head) continue;
		if (!file) throw new PatchError('the patch has a hunk before any file');
		let oldLeft = Number(head[2] ?? 1);
		let newLeft = Number(head[3] ?? 1);
		const hunk: Hunk = { oldStart: Number(head[1]), lines: [] };
		while (oldLeft > 0 || newLeft > 0) {
			const l = lines[++i];
			if (l === undefined)
				throw new PatchError(`${file.path}: the patch ends inside a hunk`);
			// "\ No newline at end of file" belongs to the line before it
			if (l.startsWith('\\')) {
				const last = hunk.lines.at(-1);
				if (last) last.noEol = true;
				continue;
			}
			// an empty line is a context line whose single blank got stripped
			const op = l === '' ? ' ' : l[0];
			if (op !== ' ' && op !== '-' && op !== '+')
				throw new PatchError(`${file.path}: "${l}" is not a line of a hunk`);
			if (op !== '+') oldLeft--;
			if (op !== '-') newLeft--;
			hunk.lines.push({ op, text: l.slice(1), noEol: false });
		}
		if (oldLeft < 0 || newLeft < 0)
			throw new PatchError(`${file.path}: a hunk is longer than it says`);
		if (lines[i + 1]?.startsWith('\\')) {
			hunk.lines[hunk.lines.length - 1].noEol = true;
			i++;
		}
		file.hunks.push(hunk);
	}
	if (!files.some(f => f.hunks.length))
		throw new PatchError('the patch changes nothing');
	return files;
};

const bare = (line: string) => line.replace(/\r?\n$/, '');

/**
 * One file's hunks on its text. A hunk goes where its old lines (context and
 * removed ones) are: at the line it names or, when the file has moved on,
 * at the nearest place after the hunk before it. The old lines must all be
 * there, apart from their line endings - no fuzz. Lines the patch leaves
 * keep their own ending, added ones get the file's.
 */
export const applyPatch = (source: string, file: FilePatch): string => {
	const out = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const eol = /\r\n/.test(source) ? '\r\n' : '\n';
	let shift = 0; // how far the lines have moved relative to the patch's numbering
	let floor = 0; // the end of the hunk before
	for (const hunk of file.hunks) {
		const old = hunk.lines.filter(l => l.op !== '+');
		// "-N,0" names the line the new ones follow
		const oldAt = old.length ? hunk.oldStart - 1 : hunk.oldStart;
		const want = Math.max(floor, oldAt + shift);
		const fits = (at: number) =>
			at >= floor &&
			at + old.length <= out.length &&
			old.every((l, k) => bare(out[at + k]) === l.text);
		let at = -1;
		for (let d = 0; at < 0 && d <= out.length; d++) {
			if (fits(want + d)) at = want + d;
			else if (d > 0 && fits(want - d)) at = want - d;
		}
		if (at < 0)
			throw new PatchError(
				`${file.path}: the lines the patch changes at line ${hunk.oldStart} are not there any more`
			);
		const fresh: string[] = [];
		let k = at;
		for (const l of hunk.lines) {
			if (l.op === '+') fresh.push(l.text + (l.noEol ? '' : eol));
			else if (l.op === ' ') fresh.push(out[k++]);
			else k++;
		}
		out.splice(at, old.length, ...fresh);
		shift = at + fresh.length - (oldAt + old.length);
		floor = at + fresh.length;
	}
	// a line that was the last one without an ending and is no longer the last
	for (let i = 0; i < out.length - 1; i++)
		if (!out[i].endsWith('\n')) out[i] += eol;
	return out.join('');
};

const sha1 = (data: string | Uint8Array) =>
	crypto.createHash('sha1').update(data).digest('hex');

/** What names a patch: its text, whatever the line endings it travelled with. */
export const patchId = (patch: string) => sha1(patch.replace(/\r\n/g, '\n'));

const contentId = (content: Uint8Array) =>
	sha1(Buffer.from(content).toString('latin1').replace(/\r\n/g, '\n'));

/**
 * Every file the patch names, as `commit` has it plus the patch. Nothing is
 * written. Bytes pass through as latin1, so text in any encoding survives.
 * Throws PatchError when the patch does not fit that commit.
 */
export const patchedFiles = async (
	dir: string,
	commit: string,
	patch: string
) => {
	const out = new Map<string, Buffer>();
	for (const file of parsePatch(
		Buffer.from(patch, 'utf8').toString('latin1')
	)) {
		let base = out.get(file.path);
		if (!base) {
			const read = await git
				.readBlob({ fs, dir, oid: commit, filepath: file.path })
				.catch(() => null);
			if (!read)
				throw new PatchError(`${file.path} is not in the addon any more`);
			base = Buffer.from(read.blob);
		}
		if (base.includes(0)) throw new PatchError(`${file.path} is not a text file`);
		out.set(
			file.path,
			Buffer.from(applyPatch(base.toString('latin1'), file), 'latin1')
		);
	}
	return out;
};

const markerFile = (dir: string) =>
	path.join(dir, '.git', 'soloshell-patch.json');

export const readPatchMarker = async (dir: string) =>
	(await fs.readJSON(markerFile(dir)).catch(() => null)) as PatchMarker | null;

/**
 * Sorts out the changed files that are exactly what our patch wrote.
 * `rest` are the others - the player's own changes. `intact` is false when a
 * file the marker lists no longer holds the patch (somebody put the
 * repository's version back): the addon then needs its patch again.
 */
export const ownPatchedRows = async (
	dir: string,
	rows: StatusRow[],
	marker: PatchMarker | null
) => {
	const rest: StatusRow[] = [];
	const ours = new Set<string>();
	for (const row of rows) {
		const [filepath, head, workdir, stage] = row;
		const id = marker?.files[filepath];
		const mine =
			!!id &&
			head === 1 &&
			workdir === 2 &&
			stage === 1 &&
			(await fs
				.readFile(path.join(dir, filepath))
				.then(b => contentId(b) === id)
				.catch(() => false));
		if (mine) ours.add(filepath);
		else rest.push(row);
	}
	const intact = Object.keys(marker?.files ?? {}).every(f => ours.has(f));
	return { rest, intact };
};

/**
 * Brings the work tree to "HEAD plus the catalog's patch" and notes it.
 * Files an earlier patch changed and this one does not go back to the
 * repository's own, as long as they are still what we wrote. No patch (any
 * more): the same, and the note goes.
 *
 * 'unfit': the patch does not fit HEAD; the files are the repository's own and
 * the addon works unpatched. `reason` says where it failed.
 */
export const applyCatalogPatch = async (
	dir: string,
	patch: string | undefined
): Promise<{ state: 'none' | 'applied' | 'unfit'; reason?: string }> => {
	const old = await readPatchMarker(dir);
	if (!patch && !old) return { state: 'none' };

	const head = await git.resolveRef({ fs, dir, ref: 'HEAD' });
	let files = new Map<string, Buffer>();
	let reason: string | undefined;
	if (patch)
		try {
			files = await patchedFiles(dir, head, patch);
		} catch (e) {
			if (!(e instanceof PatchError)) throw e;
			reason = e.message;
		}

	for (const [filepath, id] of Object.entries(old?.files ?? {})) {
		if (files.has(filepath)) continue;
		const abs = path.join(dir, filepath);
		const local = await fs.readFile(abs).catch(() => null);
		if (!local || contentId(local) !== id) continue; // a pull or the player was here
		const read = await git
			.readBlob({ fs, dir, oid: head, filepath })
			.catch(() => null);
		if (read) await fs.writeFile(abs, Buffer.from(read.blob));
	}
	for (const [filepath, content] of files)
		await fs.writeFile(path.join(dir, filepath), content);

	if (!patch) {
		await fs.remove(markerFile(dir));
		return { state: 'none' };
	}
	const marker: PatchMarker = {
		patch: patchId(patch),
		commit: head,
		applied: !reason,
		files: Object.fromEntries(
			[...files].map(([filepath, content]) => [filepath, contentId(content)])
		)
	};
	await fs.writeJSON(markerFile(dir), marker, { spaces: 1 });
	return reason ? { state: 'unfit', reason } : { state: 'applied' };
};
