import cls from 'classnames';

/** How long the end of a path that always stays readable may be. */
const TAIL_CHARS = 28;

/**
 * A long folder path shortened in its middle when space runs out: the beginning, "…", and the
 * last folders, e.g. "C:\Program Fi…\SoloShell\Client". The full path is the tooltip.
 */
const PathText = ({ path, className }: { path: string; className?: string }) => {
	// the separators stay at the start of their folder names: "C:", "\Users", "\Games"
	const parts = path.split(/(?=[\\/])/);
	let tail = parts.pop() ?? '';
	const previous = parts.at(-1);
	if (previous !== undefined && previous.length + tail.length <= TAIL_CHARS) {
		tail = previous + tail;
		parts.pop();
	}
	return (
		<span title={path} className={cls('flex min-w-0', className)}>
			<span className="truncate text-inherit [font:inherit]">{parts.join('')}</span>
			<span className="shrink-0 whitespace-nowrap text-inherit [font:inherit]">{tail}</span>
		</span>
	);
};

export default PathText;
