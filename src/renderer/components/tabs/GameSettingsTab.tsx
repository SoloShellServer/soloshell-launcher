import { AlertTriangle, Check, RotateCcw } from 'lucide-react';
import { type CSSProperties, type ReactNode, useState } from 'react';

import {
	DXVK_MOD_ID,
	FAR_CLIP,
	HD_PACK_ID,
	effectiveFarClip,
	farClipCap,
	isDxvkOn,
	isHdPackOn,
	isUltraOn
} from '~common/renderDistance';
import { ConfigWtfSchema } from '~common/schemas';
import { type PacksStatus } from '~main/types';
import { api } from '~renderer/api';
import useEdgeFade from '~renderer/hooks/useEdgeFade';
import Spinner from '~renderer/ui/Spinner';

type Config = ConfigWtfSchema;
type Key = keyof Config;
type SwitchKey = { [K in Key]: Config[K] extends boolean ? K : never }[Key];
type AmountKey = Exclude<Key, SwitchKey>;

const DEFAULTS = ConfigWtfSchema.parse({});

/*
 * The game settings, grouped as players look for them, in the style of the
 * website. They go into WoW.exe (main/modules/exePatches.ts), some also into Config.wtf
 * (configWtf.ts), the window switch only there.
 */
type Setting = { label: string; note: string } & (
	| { key: SwitchKey; recommended?: boolean }
	| { key: AmountKey; min: number; max: number; step?: number }
);

const GROUPS: { title: string; settings: Setting[] }[] = [
	{
		title: 'Gameplay',
		settings: [
			{
				key: 'alwaysAutoLoot',
				label: 'Always auto-loot',
				note: 'Loots automatically; holding the auto-loot key then loots by hand.'
			},
			// the numbers are those of main/modules/macroSlots.ts (scripts/test-macro-slots.mjs
			// compares them)
			{
				key: 'characterMacros',
				label: 'More character macros',
				note: 'A character holds 108 macros instead of 18 (126 with the 18 account macros). Switched off again, the game shows the first 18; the launcher sets the others aside and brings them back when this is on again.'
			},
			{
				key: 'nameplateRange',
				label: 'Nameplate range',
				note: 'How far away nameplates appear. Vanilla 20, Classic 41.',
				min: 0,
				max: 41
			}
		]
	},
	{
		title: 'Camera',
		settings: [
			{
				key: 'fieldOfView',
				label: 'Field of view',
				note: 'Wider view for widescreen windows. Vanilla 90, recommended 110.',
				min: 90,
				max: 180,
				step: 5
			},
			{
				key: 'cameraDistance',
				label: 'Camera distance',
				note: 'How far the camera zooms out. Vanilla 50, up to 100.',
				min: 50,
				max: 100
			},
			{
				key: 'cameraSkipFix',
				label: 'Camera skip fix',
				note: 'Stops the camera from jumping to a random direction while you turn it.',
				recommended: true
			}
		]
	},
	{
		title: 'Graphics & memory',
		settings: [
			// the end of this slider and its note follow the HD pack, its Ultra textures, DXVK and
			// Large Address Aware (renderDistanceRow below); max and note here are the plain case
			{
				key: 'farClip',
				label: 'Render distance',
				note: `How far the world is drawn. Vanilla ${FAR_CLIP.vanilla}, up to ${FAR_CLIP.max} (less while HD graphics is on).`,
				min: FAR_CLIP.min,
				max: FAR_CLIP.max,
				step: FAR_CLIP.step
			},
			{
				key: 'frillDistance',
				label: 'Ground clutter distance',
				note: 'How far grass and small plants are drawn. Vanilla 70, up to 300.',
				min: 0,
				max: 300,
				step: 5
			},
			{
				key: 'largeAddress',
				label: 'Large Address Aware',
				note: 'Lets the game use more than 2 GB of memory.',
				recommended: true
			},
			{
				key: 'forceWindowed',
				label: 'Always start in a maximized window',
				note: "Overrides the display mode set in the game's options. A way out if fullscreen stays black."
			}
		]
	},
	{
		title: 'Sound',
		settings: [
			{
				key: 'soundInBackground',
				label: 'Background sound',
				note: 'Keeps the game audible while its window is in the background.',
				recommended: true
			}
		]
	}
];

/** This tab's settings only, so "Defaults" touches nothing another tab may add to the schema. */
const TAB_KEYS = GROUPS.flatMap(g => g.settings.map(s => s.key));

/**
 * The render-distance row as it is right now. Past a distance that depends on the HD pack, its
 * Ultra textures, DXVK and Large Address Aware the game runs out of memory (renderDistance.ts), so
 * the slider ends there. The setting keeps the player's own value: a 2000 shows as 1250 while the
 * pack is on and is back when it is off, unless the slider is moved in between.
 *
 * `dxvkKnown`: DXVK is on offer or here, so the note may point to it.
 */
const renderDistanceRow = (
	wish: number,
	mods: { hd: boolean; ultra: boolean; dxvk: boolean; dxvkKnown: boolean },
	largeAddress: boolean
) => {
	const { hd, ultra, dxvk } = mods;
	const max = farClipCap({ hd, ultra, dxvk, largeAddress });
	// what the other position of the switch the note names would give back
	const restored = largeAddress
		? wish
		: effectiveFarClip(wish, farClipCap({ hd, ultra, dxvk, largeAddress: true }));
	const comesBack =
		restored > max
			? largeAddress
				? ` Your ${restored} comes back when HD graphics is off.`
				: ` Your ${restored} comes back when it is on.`
			: '';
	const withDxvk = mods.dxvkKnown && !dxvk ? ` (${FAR_CLIP.maxHdDxvk} with DXVK)` : '';
	const why = dxvk
		? 'HD graphics and DXVK are on'
		: ultra
		? 'HD graphics is on with Ultra textures'
		: 'HD graphics is on';
	return {
		max,
		value: effectiveFarClip(wish, max),
		// the steps start at the minimum; an end that is not on them (777) needs single steps
		step: (max - FAR_CLIP.min) % FAR_CLIP.step ? 1 : FAR_CLIP.step,
		note: !largeAddress
			? `How far the world is drawn. Up to ${max} without Large Address Aware.${comesBack}`
			: hd
			? `How far the world is drawn. Vanilla ${FAR_CLIP.vanilla}, up to ${max} while ${why}${withDxvk}.${comesBack}`
			: undefined
	};
};

const Switch = ({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) => (
	<button
		type="button"
		role="switch"
		aria-checked={on}
		aria-label={label}
		className="ss-switch"
		onClick={() => onChange(!on)}
	/>
);

/** A slider, and the same value as a number to type in. */
const Slider = ({
	value,
	onChange,
	min,
	max,
	step = 1,
	label
}: {
	value: number;
	onChange: (value: number) => void;
	min: number;
	max: number;
	step?: number;
	label: string;
}) => {
	// what is being typed; the value itself changes only on a usable number
	const [typing, setTyping] = useState<string>();
	const within = (n: number) => Math.min(max, Math.max(min, n));
	const filled = ((within(value) - min) / (max - min)) * 100;
	return (
		<div className="flex items-center gap-3">
			<input
				type="range"
				aria-label={label}
				className="ss-range"
				min={min}
				max={max}
				step={step}
				value={within(value)}
				style={{ '--pct': `${filled}%` } as CSSProperties}
				onChange={e => onChange(Number(e.target.value))}
			/>
			<input
				type="number"
				aria-label={`${label}, value`}
				className="ss-number"
				min={min}
				max={max}
				value={typing ?? value}
				onChange={e => setTyping(e.target.value)}
				onBlur={() => {
					const n = Number(typing);
					if (typing !== undefined && typing.trim() !== '' && !Number.isNaN(n))
						onChange(within(Math.round(n)));
					setTyping(undefined);
				}}
				onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
			/>
		</div>
	);
};

const SettingRow = ({
	label,
	note,
	recommended,
	pending,
	children
}: {
	label: string;
	note: string;
	recommended?: boolean;
	pending: boolean;
	children: ReactNode;
}) => (
	<div className="ss-setting">
		<div className="min-w-0">
			<p className="ss-setting-label">
				{label}
				{recommended && <span className="ss-pill is-live is-plain">Recommended</span>}
				{pending && (
					<span
						title="Changed, not applied yet"
						className="h-[7px] w-[7px] flex-none rounded-full bg-accent"
					/>
				)}
			</p>
			<p className="ss-setting-note">{note}</p>
		</div>
		{children}
	</div>
);

type Outcome = { tone: 'live' | 'progress' | 'rage'; text: string };

const AFTER_APPLY: Record<string, Outcome> = {
	patched: { tone: 'live', text: 'Applied. It takes effect the next time the game starts.' },
	gameRunning: { tone: 'progress', text: 'Saved, but WoW is running: close it and press Apply again.' },
	failed: { tone: 'rage', text: 'Saved, but WoW.exe could not be changed. See the launcher log.' },
	noClient: { tone: 'rage', text: 'Saved. Choose the game folder first.' }
};

const TONE = { live: 'text-live', progress: 'text-progress', rage: 'text-rage' } as const;

const GameSettingsTab = () => {
	const settings = api.settings.read.useQuery();
	const change = api.settings.change.useMutation();
	const verify = api.updater.verify.useMutation();
	const apply = api.gameSettings.apply.useMutation();

	const saved: Config = settings.data?.config ?? DEFAULTS;
	// the values moved since the last Apply; everything else is what is saved
	const [edits, setEdits] = useState<Partial<Config>>({});
	const current: Config = { ...saved, ...edits };
	const pending = (key: Key) => key in edits && edits[key] !== saved[key];
	const anyPending = TAB_KEYS.some(pending);
	const atDefaults = TAB_KEYS.every(key => current[key] === DEFAULTS[key]);

	const [busy, setBusy] = useState(false);
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const edit = <K extends Key>(key: K, value: Config[K]) => {
		setOutcome(null);
		setEdits(e => ({ ...e, [key]: value }));
	};

	// the Mods tab's HD pack and DXVK as the main process sees them (Packs.farClipState() reads
	// the same status); with the pack the render distance ends lower
	const [packs, setPacks] = useState<PacksStatus>();
	api.packs.observe.useSubscription(undefined, { onData: setPacks });
	const hdPack = packs?.packs.find(p => p.id === HD_PACK_ID);
	const dxvkMod = packs?.mods.find(m => m.id === DXVK_MOD_ID);
	const renderDistance = renderDistanceRow(
		current.farClip,
		{ hd: isHdPackOn(hdPack), ultra: isUltraOn(hdPack), dxvk: isDxvkOn(dxvkMod), dxvkKnown: !!dxvkMod },
		current.largeAddress !== false
	);

	const scroller = useEdgeFade<HTMLDivElement>();

	const applyAll = async () => {
		setBusy(true);
		setOutcome(null);
		try {
			const config = ConfigWtfSchema.parse(current);
			await change.mutateAsync({ config });
			await verify.mutateAsync();
			const { exe } = await apply.mutateAsync();
			setEdits({});
			setOutcome(AFTER_APPLY[exe] ?? null);
		} catch {
			setOutcome({ tone: 'rage', text: 'Could not apply the settings. See the launcher log.' });
		} finally {
			setBusy(false);
		}
	};

	const status = busy ? (
		<>
			<Spinner size={15} /> Applying…
		</>
	) : outcome ? (
		<>
			{outcome.tone === 'live' ? (
				<Check size={15} className="flex-none" />
			) : (
				<AlertTriangle size={15} className="flex-none" />
			)}
			{outcome.text}
		</>
	) : anyPending ? (
		'Changes not applied yet.'
	) : (
		'Changes take effect the next time the game starts.'
	);
	const statusTone = busy
		? 'text-muted'
		: outcome
		? TONE[outcome.tone]
		: anyPending
		? 'text-accent'
		: 'text-faint';

	return (
		<form
			onSubmit={e => {
				e.preventDefault();
				void applyAll();
			}}
			className="ss-surface flex min-h-0 grow flex-col !p-3"
		>
			<div
				ref={scroller}
				className="-mx-3 -mt-3 flex min-h-0 grow flex-col gap-3 overflow-y-auto px-3 pb-2 pt-3"
			>
				{GROUPS.map(group => (
					<section key={group.title}>
						<h4 className="mb-1">{group.title}</h4>
						{group.settings.map(s => {
							if (s.key === 'farClip')
								return (
									<SettingRow key={s.key} label={s.label} note={renderDistance.note ?? s.note} pending={pending(s.key)}>
										<Slider
											label={s.label}
											value={renderDistance.value}
											onChange={v => edit('farClip', v)}
											min={FAR_CLIP.min}
											max={renderDistance.max}
											step={renderDistance.step}
										/>
									</SettingRow>
								);
							if ('min' in s)
								return (
									<SettingRow key={s.key} label={s.label} note={s.note} pending={pending(s.key)}>
										<Slider
											label={s.label}
											value={current[s.key]}
											onChange={v => edit(s.key, v)}
											min={s.min}
											max={s.max}
											step={s.step}
										/>
									</SettingRow>
								);
							return (
								<SettingRow
									key={s.key}
									label={s.label}
									note={s.note}
									recommended={s.recommended}
									pending={pending(s.key)}
								>
									<Switch label={s.label} on={!!current[s.key]} onChange={v => edit(s.key, v)} />
								</SettingRow>
							);
						})}
					</section>
				))}
			</div>

			<div className="-mx-3 -mb-3 flex items-center gap-2 border-t border-line px-4 py-2">
				<p
					className={`flex min-w-0 grow items-center gap-2 text-[13px] leading-[18px] [&_*]:text-inherit ${statusTone}`}
				>
					{status}
				</p>
				<button
					type="button"
					className="ss-btn ss-btn-quiet"
					disabled={busy || atDefaults}
					title="Set every option back to the recommended value"
					onClick={() => {
						setOutcome(null);
						setEdits(e => ({ ...e, ...Object.fromEntries(TAB_KEYS.map(k => [k, DEFAULTS[k]])) }));
					}}
				>
					<RotateCcw size={14} />
					Defaults
				</button>
				<button type="submit" className="ss-btn ss-btn-primary" disabled={busy}>
					Apply
				</button>
			</div>
		</form>
	);
};

export default GameSettingsTab;
