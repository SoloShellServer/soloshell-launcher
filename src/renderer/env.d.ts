/// <reference types="vite/client" />

// The build-time values electron-vite hands the main process (.env, .env.public). Only
// MAIN_VITE_* reach it; src/main/server.ts checks them again when the launcher starts.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
interface ImportMetaEnv {
	/** the launcher API on the website backend, e.g. https://soloshell.st/api/launcher */
	readonly MAIN_VITE_SERVER_URL: string;
	/** the login server for Config.wtf; 127.0.0.1 when unset */
	readonly MAIN_VITE_REALM_LIST?: string;
}
