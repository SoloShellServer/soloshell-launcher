import { type CSSProperties, type ReactNode } from 'react';

/** |cAARRGGBB starts a colour (alpha ignored), |r ends it; any case (some addons write |CFF). */
const CODE = /\|c[0-9a-f]{2}([0-9a-f]{6})|\|r/gi;

/** Splits text with WoW colour codes into plain and coloured runs. */
export const colourRuns = (text: string) => {
	const runs: { text: string; colour?: string }[] = [];
	let colour: string | undefined;
	let from = 0;
	for (const m of text.matchAll(CODE)) {
		if (m.index! > from) runs.push({ text: text.slice(from, m.index), colour });
		colour = m[1] ? `#${m[1]}` : undefined;
		from = m.index! + m[0].length;
	}
	if (from < text.length) runs.push({ text: text.slice(from), colour });
	return runs;
};

/** A title or note as the game shows it: in its colours, without the codes. */
const WowText = ({
	children,
	className,
	style
}: {
	children: string;
	className?: string;
	style?: CSSProperties;
}) => {
	const parts: ReactNode[] = colourRuns(children).map((run, i) =>
		run.colour ? (
			<span key={i} style={{ color: run.colour }} className="text-[length:inherit] leading-[inherit]">
				{run.text}
			</span>
		) : (
			run.text
		)
	);
	return (
		<p className={className} style={style}>
			{parts}
		</p>
	);
};

export default WowText;
