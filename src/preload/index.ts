import { exposeElectronTRPC } from 'electron-trpc/main';

// The page reaches the main process only through tRPC (src/main/api); nothing else from Node or
// Electron is handed to it.
process.once('loaded', () => {
	exposeElectronTRPC();
});
