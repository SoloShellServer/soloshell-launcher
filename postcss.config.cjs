// Tailwind builds the styles (tailwind.config.ts); autoprefixer adds what Chromium still wants prefixed.
module.exports = {
	plugins: [require('tailwindcss'), require('autoprefixer')]
};
