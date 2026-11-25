const BINARY_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/**
 * A size as the update panel shows it: binary steps (1 KB = 1024 B), two decimals, e.g.
 * "9.32 GB" for the whole client.
 */
export const formatBytes = (bytes: number) => {
	const n = Math.max(0, bytes);
	const step =
		n < 1024
			? 0
			: Math.min(BINARY_UNITS.length - 1, Math.floor(Math.log2(n) / 10));
	return `${(n / 2 ** (10 * step)).toFixed(2)} ${BINARY_UNITS[step]}`;
};

/**
 * A download speed as download windows show it: KB/s below one megabyte per second, MB/s from
 * there on. Decimal units (1 MB = 1000 KB), like the pack sizes next to it in the Mods tab.
 */
export const formatSpeed = (bytesPerSecond: number) => {
	const kb = Math.max(0, bytesPerSecond) / 1000;
	if (kb < 999.5) return `${Math.round(kb)} KB/s`;
	const mb = kb / 1000;
	return `${mb < 99.95 ? mb.toFixed(1) : Math.round(mb)} MB/s`;
};
