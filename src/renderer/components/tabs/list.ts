import AddonsTab from './AddonsTab';
import GameSettingsTab from './GameSettingsTab';
import ModsTab from './ModsTab';

/** The header's tabs, in their order. With none open (the logo) the news shows. */
export const TABS = [
	{ id: 'settings', label: 'Game settings', View: GameSettingsTab },
	{ id: 'addons', label: 'Addons', View: AddonsTab },
	{ id: 'mods', label: 'Mods', View: ModsTab }
] as const;

export type TabId = (typeof TABS)[number]['id'];
