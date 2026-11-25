import { initTRPC } from '@trpc/server';
import superjson from 'superjson';

/**
 * The window calls the main process through tRPC over Electron's IPC (electron-trpc); superjson
 * carries undefined, dates and maps across unchanged.
 */
const api = initTRPC.create({ transformer: superjson });

export const router = api.router;
export const procedure = api.procedure;
