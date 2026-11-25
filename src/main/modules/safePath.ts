import path from 'node:path';

/*
 * Every file or folder name that comes from a server (the client manifest, the addon catalog and
 * its collection lists, the graphics mod's offer) passes here before it becomes a path on the
 * player's disk. A name is one plain name: no folder of its own, no way up, nothing Windows reads
 * as something else. Even a server in someone else's hands cannot reach outside the folder the
 * launcher writes into, let alone delete there.
 */

/** Characters Windows forbids in a name, the two separators among them, and control characters. */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/;

/** Device names Windows opens in place of a file, with or without an extension (NUL, COM1.txt ...). */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/**
 * One plain file or folder name. Not `.` or `..` (or any name of only dots), and no trailing dot or
 * space: Windows drops those, so ".. " would be "..". No leading space either.
 */
export const isPlainName = (name: unknown): name is string =>
	typeof name === 'string' &&
	name.length > 0 &&
	name.length <= 255 &&
	!/^\.+$/.test(name) &&
	!FORBIDDEN.test(name) &&
	!/[. ]$/.test(name) &&
	!/^ /.test(name) &&
	!DEVICE.test(name);

export class UnsafePathError extends Error {}

/**
 * `root` joined with names that were checked before (a manifest checked as a whole) or that come
 * from the disk itself; the result is checked against the root. No names: the root.
 */
export const within = (root: string, names: readonly string[]) => {
	const base = path.resolve(root);
	const full = path.resolve(base, ...names);
	const rel = path.relative(base, full);
	if (names.length && (!rel || rel.startsWith('..') || path.isAbsolute(rel)))
		throw new UnsafePathError(`A path outside ${base} was refused: "${names.join('/')}"`);
	return full;
};

/**
 * `root` joined with names straight from a server, each checked with isPlainName first. Throws
 * UnsafePathError instead of returning a path outside the root.
 */
export const inside = (root: string, names: readonly string[]) => {
	if (!names.length || names.some(n => !isPlainName(n)))
		throw new UnsafePathError(
			`The server named a path the launcher refuses: "${names.map(String).join('/')}"`
		);
	return within(root, names);
};

/** A relative path from a server with `/` between its names ("Textures/Icon.tga"), split and checked. */
export const insideRel = (root: string, rel: string) => inside(root, rel.split('/'));
