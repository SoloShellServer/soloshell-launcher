import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getQueryKey } from '@trpc/react-query';
import { ipcLink } from 'electron-trpc/renderer';
import superjson from 'superjson';

import { api } from './api';
import CrashScreen from './CrashScreen';
import Launcher from './Launcher';

import './index.css';

/**
 * Everything the page shows comes from the main process; a query is fetched once and kept until a
 * mutation or a subscription brings new data, never again on its own (window focus, retries).
 */
const queries = new QueryClient({
	defaultOptions: {
		queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false }
	}
});

// a changed setting goes straight into the cached settings, so every reader sees it at once
queries.setMutationDefaults(getQueryKey(api.settings.change), {
	onSuccess: settings =>
		queries.setQueryData(getQueryKey(api.settings.read, undefined, 'query'), settings)
});

const client = api.createClient({ transformer: superjson, links: [ipcLink()] });

createRoot(document.getElementById('launcher')!).render(
	<StrictMode>
		<CrashScreen>
			<api.Provider client={client} queryClient={queries}>
				<QueryClientProvider client={queries}>
					<Launcher />
				</QueryClientProvider>
			</api.Provider>
		</CrashScreen>
	</StrictMode>
);
