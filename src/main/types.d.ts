// The main process's types the window uses (tsconfig.web.json includes this file). Types only:
// nothing from the main process ends up in the page's bundle.
export type { AppRouter } from './api';
export type { UpdaterStatus, UpdateFile } from './modules/updater';
export type { AddonsStatus } from './modules/addons';
export type { AddonData } from '../common/schemas';
export type { SelfUpdateStatus } from './modules/selfUpdate';
export type { AccountStatus, SignInResult } from './modules/account';
export type {
	PacksStatus,
	PackStatus,
	PackModuleStatus,
	ModStatus,
	GfxStatus
} from './modules/packs';
