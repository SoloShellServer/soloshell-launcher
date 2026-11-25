// The rings and spiral behind the website's hero (website/src/pages/Home.tsx,
// spiral maths from website/src/components/spiral.ts).

const PHI = (1 + Math.sqrt(5)) / 2;

const spiralPath = (r: number, turns: number, endAngle: number, steps: number) => {
	const total = turns * 2 * Math.PI;
	let d = '';
	for (let i = 0; i <= steps; i++) {
		const t = (total * i) / steps;
		const k = Math.pow(PHI, ((t - total) * 2) / Math.PI) * r;
		const a = endAngle - total + t;
		d += `${i ? 'L' : 'M'}${(k * Math.cos(a)).toFixed(2)} ${(k * Math.sin(a)).toFixed(2)}`;
	}
	return d;
};

const MOTIF = spiralPath(420, 2.6, Math.PI * 0.2, 360);

const Motif = ({ className }: { className?: string }) => (
	<svg
		viewBox="-460 -460 920 920"
		aria-hidden="true"
		className={className}
		fill="none"
		stroke="rgb(226 180 92 / 10%)"
		strokeWidth={1.2}
	>
		<circle r="440" />
		<circle r="272" />
		<circle r="168" />
		<path d={MOTIF} strokeWidth={1.6} />
	</svg>
);

export default Motif;
