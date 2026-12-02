import fs from 'fs';
import os from 'os';
import path from 'path';

export type AutopilotMasterMode = 'auto' | 'paused' | 'manual';
export type AutopilotStrategy = 'vpd_smart' | 'classic_rules';
export type VpdIdleAction = 'off' | 'fan_low';
export type AutopilotDecisionStatus =
  | 'active'
  | 'in_range'
  | 'dry_air_warning'
  | 'cooldown'
  | 'paused'
  | 'manual'
  | 'offline'
  | 'safety_cutoff'
  | 'water_full'
  | 'idle';

export interface VpdSmartConfig {
  allowCool: boolean;
  allowDry: boolean;
  allowHeat: boolean;
  autoFanSpeed: boolean;
  swingHorizontal: boolean;
  idleAction: VpdIdleAction;
  hysteresisKpa: number;
  cooldownMinutes: number;
}

export interface AutopilotDecision {
  status: AutopilotDecisionStatus;
  headline: string;
  detail?: string | null;
  photoperiod?: 'day' | 'night';
  tC?: number | null;
  rh?: number | null;
  vpd?: number | null;
  cooldownRemainingSec?: number;
  deviceOnline?: boolean | null;
  waterFull?: boolean;
  lastShellyAt?: string | null;
  evaluatedAt: string;
}

export interface AutopilotControlStore {
  masterMode: AutopilotMasterMode;
  strategy: AutopilotStrategy;
  pauseUntil: string | null;
  pauseReason: 'user_pause' | 'manual_override' | null;
  manualOverrideMinutes: number;
  nightQuietMode: boolean;
  staleSensorTimeoutMin: number;
  vpdConfig: VpdSmartConfig;
  lastDecision: AutopilotDecision | null;
  updatedAt: string;
}

export const DEFAULT_VPD_SMART_CONFIG: VpdSmartConfig = {
  allowCool: true,
  allowDry: true,
  allowHeat: true,
  autoFanSpeed: true,
  swingHorizontal: false,
  idleAction: 'off',
  hysteresisKpa: 0.05,
  cooldownMinutes: 5,
};

export function normalizeVpdConfig(
  input?: Partial<VpdSmartConfig> | null,
  base: VpdSmartConfig = DEFAULT_VPD_SMART_CONFIG
): VpdSmartConfig {
  const src = input && typeof input === 'object' ? input : {};
  const hystRaw = Number(src.hysteresisKpa);
  const coolRaw = Number(src.cooldownMinutes);
  return {
    allowCool: typeof src.allowCool === 'boolean' ? src.allowCool : base.allowCool,
    allowDry: typeof src.allowDry === 'boolean' ? src.allowDry : base.allowDry,
    allowHeat: typeof src.allowHeat === 'boolean' ? src.allowHeat : base.allowHeat,
    autoFanSpeed: typeof src.autoFanSpeed === 'boolean' ? src.autoFanSpeed : base.autoFanSpeed,
    swingHorizontal: typeof src.swingHorizontal === 'boolean' ? src.swingHorizontal : base.swingHorizontal,
    idleAction: src.idleAction === 'fan_low' || src.idleAction === 'off' ? src.idleAction : base.idleAction,
    hysteresisKpa: Number.isFinite(hystRaw)
      ? Math.round(Math.max(0.01, Math.min(0.3, hystRaw)) * 100) / 100
      : base.hysteresisKpa,
    cooldownMinutes: Number.isFinite(coolRaw)
      ? Math.max(1, Math.min(30, Math.round(coolRaw)))
      : base.cooldownMinutes,
  };
}

export const AUTOPILOT_CONTROL_FILE =
  process.platform === 'win32'
    ? path.join(os.tmpdir(), 'autopilot_control.json')
    : '/opt/crm-cannabis-next/autopilot_control.json';

function buildDefaults(): AutopilotControlStore {
  return {
    masterMode: 'auto',
    strategy: 'vpd_smart',
    pauseUntil: null,
    pauseReason: null,
    manualOverrideMinutes: 30,
    nightQuietMode: false,
    staleSensorTimeoutMin: 40,
    vpdConfig: { ...DEFAULT_VPD_SMART_CONFIG },
    lastDecision: null,
    updatedAt: new Date().toISOString(),
  };
}

function writeStoreAtomic(store: AutopilotControlStore): void {
  try {
    const dir = path.dirname(AUTOPILOT_CONTROL_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${AUTOPILOT_CONTROL_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, AUTOPILOT_CONTROL_FILE);
  } catch (e) {
    // Ignore FS errors on read-only environments
  }
}

export function readAutopilotControl(): AutopilotControlStore {
  const defaults = buildDefaults();
  try {
    if (fs.existsSync(AUTOPILOT_CONTROL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTOPILOT_CONTROL_FILE, 'utf8'));
      const store: AutopilotControlStore = {
        masterMode:
          parsed.masterMode === 'paused' || parsed.masterMode === 'manual' ? parsed.masterMode : 'auto',
        strategy: parsed.strategy === 'classic_rules' ? 'classic_rules' : 'vpd_smart',
        pauseUntil: typeof parsed.pauseUntil === 'string' ? parsed.pauseUntil : null,
        pauseReason:
          parsed.pauseReason === 'user_pause' || parsed.pauseReason === 'manual_override'
            ? parsed.pauseReason
            : null,
        manualOverrideMinutes: Number.isFinite(Number(parsed.manualOverrideMinutes))
          ? Math.max(0, Math.min(240, Math.round(Number(parsed.manualOverrideMinutes))))
          : defaults.manualOverrideMinutes,
        nightQuietMode: Boolean(parsed.nightQuietMode),
        staleSensorTimeoutMin: Number.isFinite(Number(parsed.staleSensorTimeoutMin))
          ? Math.max(0, Math.min(240, Math.round(Number(parsed.staleSensorTimeoutMin))))
          : defaults.staleSensorTimeoutMin,
        vpdConfig: normalizeVpdConfig(parsed.vpdConfig, defaults.vpdConfig),
        lastDecision: parsed.lastDecision && typeof parsed.lastDecision === 'object' ? parsed.lastDecision : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
      };

      if (store.masterMode === 'paused' && store.pauseUntil) {
        const untilMs = new Date(store.pauseUntil).getTime();
        if (!Number.isNaN(untilMs) && Date.now() >= untilMs) {
          store.masterMode = 'auto';
          store.pauseUntil = null;
          store.pauseReason = null;
          store.updatedAt = new Date().toISOString();
          writeStoreAtomic(store);
        }
      }
      return store;
    }
  } catch (e) {}
  return defaults;
}

export function updateAutopilotControl(
  patch: Partial<Omit<AutopilotControlStore, 'vpdConfig'>> & { vpdConfig?: Partial<VpdSmartConfig> }
): AutopilotControlStore {
  const current = readAutopilotControl();
  const next: AutopilotControlStore = {
    ...current,
    ...patch,
    vpdConfig: patch.vpdConfig ? normalizeVpdConfig(patch.vpdConfig, current.vpdConfig) : current.vpdConfig,
    updatedAt: new Date().toISOString(),
  };
  writeStoreAtomic(next);
  return next;
}

export function triggerManualOverrideHold(reasonDetail?: string): AutopilotControlStore {
  const current = readAutopilotControl();
  if (current.masterMode === 'auto' && current.manualOverrideMinutes > 0) {
    const untilIso = new Date(Date.now() + current.manualOverrideMinutes * 60_000).toISOString();
    return updateAutopilotControl({
      masterMode: 'paused',
      pauseReason: 'manual_override',
      pauseUntil: untilIso,
      lastDecision: {
        ...(current.lastDecision || {}),
        status: 'paused',
        headline: `Respeto de control manual activo (${current.manualOverrideMinutes} min)`,
        detail: reasonDetail || 'Pausado temporalmente por intervención manual del usuario.',
        evaluatedAt: new Date().toISOString(),
      },
    });
  }
  return current;
}
