import { type Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';

/** The website's colour tokens, same names and values as website/src/styles/tokens.css. */
const palette = {
	bg: '#14110e',
	bgDeep: '#0f0d0b',
	surface: '#1b1714',
	raised: '#221d19',
	ink: '#efe7da',
	muted: '#b3a896',
	faint: '#8c8272',
	line: '#2f2922',
	lineStrong: '#4b4137',
	accent: '#e2b45c',
	accentHover: '#ecc475',
	accentInk: '#1a1307',
	accentSoft: '#372a15',
	link: '#e9c47d',
	live: '#a3c872',
	liveSoft: '#26301a',
	progress: '#eb9258',
	progressSoft: '#3b2518',
	rage: '#c9533f'
};

const config: Config = {
	content: ['./src/renderer/index.html', './src/renderer/**/*.{ts,tsx}'],
	theme: {
		colors: {
			...palette,
			inherit: 'inherit',
			current: 'currentColor',
			transparent: 'transparent'
		},
		// a short scale in doubling steps; anything else is written as an exact px value
		spacing: Object.fromEntries(
			[0, 4, 8, 16, 32, 64, 128, 256, 512].map((px, step) => [step, `${px}px`])
		),
		extend: {
			fontFamily: {
				display: ['"Bricolage Grotesque Variable"', '"Segoe UI"', 'system-ui', 'sans-serif'],
				body: ['Figtree', '"Segoe UI"', 'system-ui', 'sans-serif'],
				mono: ['"IBM Plex Mono"', '"Cascadia Mono"', 'Consolas', 'monospace']
			}
		}
	},
	plugins: [
		// hover and keyboard focus look the same
		plugin(({ addVariant }) => addVariant('hocus', ['&:hover', '&:focus-visible']))
	]
};

export default config;
