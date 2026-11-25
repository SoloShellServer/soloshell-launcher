import { createTRPCReact } from '@trpc/react-query';

import { type AppRouter } from '~main/types';

/**
 * The main process as React hooks: api.<route>.<procedure>.useQuery / useMutation /
 * useSubscription (src/main/api). The calls travel over Electron's IPC (boot.tsx).
 */
export const api = createTRPCReact<AppRouter>();
