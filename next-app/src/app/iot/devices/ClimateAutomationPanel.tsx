"use client";

import React, { useState, useEffect, useRef } from 'react';
import {
  Sun,
  Moon,
  Thermometer,
  Droplets,
  Activity,
  Zap,
  CheckCircle2,
  Clock,
  RefreshCw,
  Plus,
  Trash2,
  Sliders,
  ShieldCheck,
  Cpu,
  Loader2,
  Bot,
  User,
  Pencil,
  Link2,
  Snowflake,
  Flame,
  Power,
  X,
  Wind,
  MoveHorizontal,
  Target,
  Wifi,
  AlertTriangle,
  Pause,
  Play,
  Hand,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
} from 'lucide-react';
import TuyaAcPanel from './TuyaAcPanel';
import type { AutopilotControlStore, VpdSmartConfig } from '@/lib/iot/autopilotControl';

const DEFAULT_VPD_SMART_CONFIG: VpdSmartConfig = {
  allowCool: true,
  allowDry: true,
  allowHeat: true,
  autoFanSpeed: true,
  swingHorizontal: false,
  idleAction: 'off',
  hysteresisKpa: 0.05,
  cooldownMinutes: 10,
};
import {
  parseCommandMeta,
  EquipmentRuntimeState,
  ExecutingSequenceState,
  formatRelativeTimeAr,
} from './BroadlinkPanel';

interface ProfilePreset {
  label: string;
  phase: string;
  day_temp_min: number;
  day_temp_max: number;
  day_humidity_min: number;
  day_humidity_max: number;
  day_vpd_min: number;
  day_vpd_max: number;
  night_temp_min: number;
  night_temp_max: number;
  night_humidity_min: number;
  night_humidity_max: number;
  night_vpd_min: number;
  night_vpd_max: number;
}

const PROFILE_PRESETS: ProfilePreset[] = [
  {
    label: 'Vegetativo Estándar',
    phase: 'vegetative',
    day_temp_min: 24,
    day_temp_max: 27,
    day_humidity_min: 55,
    day_humidity_max: 65,
    day_vpd_min: 1.05,
    day_vpd_max: 1.35,
    night_temp_min: 19,
    night_temp_max: 22,
    night_humidity_min: 45,
    night_humidity_max: 55,
    night_vpd_min: 0.8,
    night_vpd_max: 1.05,
  },
  {
    label: 'Floración Temprana',
    phase: 'flowering_early',
    day_temp_min: 23,
    day_temp_max: 26,
    day_humidity_min: 48,
    day_humidity_max: 58,
    day_vpd_min: 1.15,
    day_vpd_max: 1.45,
    night_temp_min: 18,
    night_temp_max: 21,
    night_humidity_min: 42,
    night_humidity_max: 50,
    night_vpd_min: 0.9,
    night_vpd_max: 1.15,
  },
  {
    label: 'Floración Tardía',
    phase: 'flowering_late',
    day_temp_min: 21,
    day_temp_max: 25,
    day_humidity_min: 40,
    day_humidity_max: 50,
    day_vpd_min: 1.25,
    day_vpd_max: 1.55,
    night_temp_min: 17,
    night_temp_max: 20,
    night_humidity_min: 38,
    night_humidity_max: 46,
    night_vpd_min: 0.95,
    night_vpd_max: 1.25,
  },
  {
    label: 'Secado / Curado',
    phase: 'drying',
    day_temp_min: 18,
    day_temp_max: 21,
    day_humidity_min: 55,
    day_humidity_max: 62,
    day_vpd_min: 0.8,
    day_vpd_max: 1.0,
    night_temp_min: 18,
    night_temp_max: 21,
    night_humidity_min: 55,
    night_humidity_max: 62,
    night_vpd_min: 0.8,
    night_vpd_max: 1.0,
  },
];

function getParamLabel(param: string): string {
  if (param === 'temperature') return 'Temperatura';
  if (param === 'humidity') return 'Humedad';
  if (param === 'vpd') return 'VPD Foliar';
  if (param === 'all_climate') return 'Clima Completo (Temp + Hum)';
  return param;
}

function getParamUnit(param: string): string {
  if (param === 'temperature') return '°C';
  if (param === 'humidity') return '%';
  if (param === 'vpd') return ' kPa';
  return '';
}

function getOperatorSymbol(cond: string): string {
  if (cond === 'greater_than') return '>';
  if (cond === 'less_than') return '<';
  if (cond === 'gte') return '>=';
  if (cond === 'lte') return '<=';
  return cond;
}

function getProfileBound(profile: any, mode: 'day' | 'night', param: string, bound: 'min' | 'max'): number | null {
  if (!profile) return null;
  const colParam = param === 'temperature' ? 'temp' : param === 'humidity' ? 'humidity' : 'vpd';
  const val = Number(profile[`${mode}_${colParam}_${bound}`]);
  return Number.isFinite(val) ? val : null;
}

function describeCondition(
  param: string,
  cond: string,
  source: string,
  manualVal: any,
  hyst: any,
  activeProfile: any
): { title: string; resolvedPreview: string } {
  const unit = getParamUnit(param);
  const src = source || 'manual';
  const h = Math.max(0, Number(hyst) || 0);

  if (src === 'profile_in_range') {
    if (param === 'all_climate') {
      const dTMin = getProfileBound(activeProfile, 'day', 'temperature', 'min');
      const dTMax = getProfileBound(activeProfile, 'day', 'temperature', 'max');
      const dHMax = getProfileBound(activeProfile, 'day', 'humidity', 'max');
      const nTMin = getProfileBound(activeProfile, 'night', 'temperature', 'min');
      const nTMax = getProfileBound(activeProfile, 'night', 'temperature', 'max');
      const nHMax = getProfileBound(activeProfile, 'night', 'humidity', 'max');

      const dPrev =
        dTMin !== null && dTMax !== null && dHMax !== null
          ? `☀️ ${Number((dTMin + Math.min(h, (dTMax - dTMin) * 0.45)).toFixed(1))}–${Number((dTMax - Math.min(h, (dTMax - dTMin) * 0.45)).toFixed(1))}°C y H <= ${Number((dHMax - Math.max(2, h * 2)).toFixed(0))}%`
          : '';
      const nPrev =
        nTMin !== null && nTMax !== null && nHMax !== null
          ? `🌙 ${Number((nTMin + Math.min(h, (nTMax - nTMin) * 0.45)).toFixed(1))}–${Number((nTMax - Math.min(h, (nTMax - nTMin) * 0.45)).toFixed(1))}°C y H <= ${Number((nHMax - Math.max(2, h * 2)).toFixed(0))}%`
          : '';
      return {
        title: `Temp y Hum dentro de Consigna (margen histéresis)`,
        resolvedPreview: [dPrev, nPrev].filter(Boolean).join(' | '),
      };
    }

    const dMin = getProfileBound(activeProfile, 'day', param, 'min');
    const dMax = getProfileBound(activeProfile, 'day', param, 'max');
    const nMin = getProfileBound(activeProfile, 'night', param, 'min');
    const nMax = getProfileBound(activeProfile, 'night', param, 'max');
    const dPrev =
      dMin !== null && dMax !== null
        ? `☀️ ${(dMin + Math.min(h, (dMax - dMin) * 0.45)).toFixed(param === 'vpd' ? 2 : 1)}–${(dMax - Math.min(h, (dMax - dMin) * 0.45)).toFixed(param === 'vpd' ? 2 : 1)}${unit}`
        : '';
    const nPrev =
      nMin !== null && nMax !== null
        ? `🌙 ${(nMin + Math.min(h, (nMax - nMin) * 0.45)).toFixed(param === 'vpd' ? 2 : 1)}–${(nMax - Math.min(h, (nMax - nMin) * 0.45)).toFixed(param === 'vpd' ? 2 : 1)}${unit}`
        : '';
    return {
      title: `${getParamLabel(param)} dentro de Consigna`,
      resolvedPreview: [dPrev, nPrev].filter(Boolean).join(' | '),
    };
  }

  if (src === 'profile_max' || src === 'profile_min') {
    const bound = src === 'profile_max' ? 'max' : 'min';
    const dVal = getProfileBound(activeProfile, 'day', param, bound);
    const nVal = getProfileBound(activeProfile, 'night', param, bound);

    const calcEff = (base: number | null) => {
      if (base === null) return null;
      if (src === 'profile_max' && cond === 'less_than') return Number((base - h).toFixed(2));
      if (src === 'profile_min' && cond === 'greater_than') return Number((base + h).toFixed(2));
      return base;
    };

    const op =
      src === 'profile_max' && cond === 'less_than'
        ? '<='
        : src === 'profile_min' && cond === 'greater_than'
        ? '>='
        : getOperatorSymbol(cond);

    const dEff = calcEff(dVal);
    const nEff = calcEff(nVal);
    const dPrev = dEff !== null ? `☀️ ${op} ${dEff}${unit}` : '';
    const nPrev = nEff !== null ? `🌙 ${op} ${nEff}${unit}` : '';

    return {
      title: `${getParamLabel(param)} ${op} ${bound === 'max' ? 'Máx Consigna' : 'Mín Consigna'}`,
      resolvedPreview: [dPrev, nPrev].filter(Boolean).join(' | '),
    };
  }

  return {
    title: `${getParamLabel(param)} ${getOperatorSymbol(cond)} ${manualVal}${unit}`,
    resolvedPreview: 'Umbral fijo manual',
  };
}

type AutopilotSlotKey = 'cool' | 'heat' | 'dry' | 'off';
type TriStateToggle = 'keep' | 'on' | 'off';
type TuyaThermostatMode = 'shelly_master' | 'ac_internal';

interface AutopilotSlotConfig {
  enabled: boolean;
  photoperiod: 'both' | 'day' | 'night';
  thermostatMode: TuyaThermostatMode;
  temp_set: number;
  windspeed: 'low' | 'med' | 'high' | 'keep';
  windshakeH: TriStateToggle;
  Sleeping_mode: TriStateToggle;
  timerMinutes: number;
}

interface AutopilotState {
  hysteresis: number;
  cooldown_minutes: number;
  slots: Record<AutopilotSlotKey, AutopilotSlotConfig>;
}

const DEFAULT_AUTOPILOT_STATE: AutopilotState = {
  hysteresis: 1.0,
  cooldown_minutes: 10,
  slots: {
    cool: {
      enabled: true,
      photoperiod: 'both',
      thermostatMode: 'shelly_master',
      temp_set: 16,
      windspeed: 'high',
      windshakeH: 'keep',
      Sleeping_mode: 'keep',
      timerMinutes: 0,
    },
    heat: {
      enabled: true,
      photoperiod: 'both',
      thermostatMode: 'shelly_master',
      temp_set: 31,
      windspeed: 'med',
      windshakeH: 'keep',
      Sleeping_mode: 'keep',
      timerMinutes: 0,
    },
    dry: {
      enabled: true,
      photoperiod: 'both',
      thermostatMode: 'shelly_master',
      temp_set: 22,
      windspeed: 'low',
      windshakeH: 'keep',
      Sleeping_mode: 'keep',
      timerMinutes: 0,
    },
    off: {
      enabled: true,
      photoperiod: 'both',
      thermostatMode: 'shelly_master',
      temp_set: 24,
      windspeed: 'keep',
      windshakeH: 'keep',
      Sleeping_mode: 'keep',
      timerMinutes: 0,
    },
  },
};

const AUTOPILOT_RULE_NAMES: Record<AutopilotSlotKey, string> = {
  cool: 'Aire Portátil — Enfriar (Sobre Máx Consigna)',
  heat: 'Aire Portátil — Calefaccionar (Bajo Mín Consigna)',
  dry: 'Aire Portátil — Deshumidificar (Hum Alta sin Frío)',
  off: 'Aire Portátil — Apagar (En Rango Consigna)',
};

function parseJsonSafe(raw: any): Record<string, any> {
  try {
    if (typeof raw === 'string' && raw.trim().startsWith('{')) return JSON.parse(raw);
  } catch {}
  return {};
}

function parseTuyaPropsSafe(hexCode: any): Record<string, any> | null {
  try {
    if (typeof hexCode === 'string' && hexCode.startsWith('TUYA:')) {
      return JSON.parse(hexCode.slice(5));
    }
  } catch {}
  return null;
}

function getRuleAutopilotSlot(rule: any, cmds: any[]): AutopilotSlotKey | null {
  const cmd = cmds.find(c => c.id === rule?.command_id) || rule?.broadlink_commands;
  const meta = parseJsonSafe(cmd?.device_ip);
  if (meta.autopilotSlot === 'cool' || meta.autopilotSlot === 'heat' || meta.autopilotSlot === 'dry' || meta.autopilotSlot === 'off') {
    return meta.autopilotSlot;
  }
  const exactEntry = (Object.entries(AUTOPILOT_RULE_NAMES) as Array<[AutopilotSlotKey, string]>).find(
    ([, name]) => rule?.name === name
  );
  return exactEntry ? exactEntry[0] : null;
}

function hydrateAutopilotFromServer(rulesList: any[], cmdsList: any[]): {
  state: AutopilotState;
  managedRuleIds: Set<string>;
} {
  const next: AutopilotState = {
    hysteresis: 1.0,
    cooldown_minutes: 10,
    slots: {
      cool: { ...DEFAULT_AUTOPILOT_STATE.slots.cool },
      heat: { ...DEFAULT_AUTOPILOT_STATE.slots.heat },
      dry: { ...DEFAULT_AUTOPILOT_STATE.slots.dry },
      off: { ...DEFAULT_AUTOPILOT_STATE.slots.off },
    },
  };
  const managedRuleIds = new Set<string>();
  const tuyaCmds = (cmdsList || []).filter(c => c.hex_code?.startsWith('TUYA:'));
  let foundSharedTiming = false;

  (['cool', 'heat', 'dry', 'off'] as AutopilotSlotKey[]).forEach(slotKey => {
    const matchedRule = (rulesList || []).find(r => getRuleAutopilotSlot(r, cmdsList) === slotKey);
    if (matchedRule) {
      managedRuleIds.add(matchedRule.id);
      if (!foundSharedTiming) {
        foundSharedTiming = true;
        if (Number.isFinite(Number(matchedRule.hysteresis))) {
          next.hysteresis = Number(matchedRule.hysteresis);
        }
        if (Number.isFinite(Number(matchedRule.cooldown_minutes))) {
          next.cooldown_minutes = Number(matchedRule.cooldown_minutes);
        }
      }
      next.slots[slotKey].enabled = matchedRule.is_active !== false;
      next.slots[slotKey].photoperiod = matchedRule.mode || 'both';
    }

    const cmd =
      (matchedRule && (cmdsList.find(c => c.id === matchedRule.command_id) || matchedRule.broadlink_commands)) ||
      tuyaCmds.find(c => parseJsonSafe(c.device_ip).autopilotSlot === slotKey) ||
      tuyaCmds.find(c => {
        const p = parseTuyaPropsSafe(c.hex_code);
        if (!p) return false;
        if (slotKey === 'cool') return p.Power !== false && p.mode === 'cold';
        if (slotKey === 'heat') return p.Power !== false && p.mode === 'hot';
        if (slotKey === 'dry') return p.Power !== false && p.mode === 'wet';
        return p.Power === false;
      });

    if (cmd) {
      const meta = parseJsonSafe(cmd.device_ip);
      const props = parseTuyaPropsSafe(cmd.hex_code) || {};
      const slot = next.slots[slotKey];

      if (meta.thermostatMode === 'ac_internal' || meta.thermostatMode === 'shelly_master') {
        slot.thermostatMode = meta.thermostatMode;
      } else if (
        (slotKey === 'cool' && typeof props.temp_set === 'number' && props.temp_set !== 16) ||
        (slotKey === 'heat' && typeof props.temp_set === 'number' && props.temp_set !== 31)
      ) {
        slot.thermostatMode = 'ac_internal';
      } else {
        slot.thermostatMode = 'shelly_master';
      }

      if (typeof props.temp_set === 'number') slot.temp_set = props.temp_set;
      if (props.windspeed === 'low' || props.windspeed === 'med' || props.windspeed === 'high') {
        slot.windspeed = props.windspeed;
      }
      slot.windshakeH = props.windshakeH === true ? 'on' : props.windshakeH === false ? 'off' : 'keep';
      slot.Sleeping_mode = props.Sleeping_mode === true ? 'on' : props.Sleeping_mode === false ? 'off' : 'keep';
      slot.timerMinutes = slotKey === 'off' ? Number(props.TimerOn || 0) || 0 : Number(props.TimerOff || 0) || 0;
    }
  });

  return { state: next, managedRuleIds };
}

const DEFAULT_INLINE_TUYA = {
  commandId: '' as string,
  power: true,
  mode: 'cold' as 'cold' | 'hot' | 'wet' | 'wind',
  thermostatMode: 'shelly_master' as TuyaThermostatMode,
  temp_set: 16,
  windspeed: 'high' as 'low' | 'med' | 'high' | 'keep',
  windshakeH: 'keep' as TriStateToggle,
  Sleeping_mode: 'keep' as TriStateToggle,
  timerMinutes: 0,
};

const DEFAULT_RULE_FORM = {
  id: '' as string,
  name: '',
  mode: 'both',
  target_parameter: 'temperature',
  condition: 'greater_than',
  threshold_source: 'profile_max',
  threshold_value: 27,
  hysteresis: 1.0,
  cooldown_minutes: 10,
  priority: 5,
  action_type: 'activate',
  hasSecondary: false,
  secondary_parameter: 'temperature',
  secondary_condition: 'gte',
  secondary_threshold_source: 'profile_min',
  secondary_threshold_value: 24,
  actionMode: 'tuya_custom' as 'tuya_custom' | 'existing',
  tuyaAction: { ...DEFAULT_INLINE_TUYA },
  command_id: '',
  is_active: true,
};

export default function ClimateAutomationPanel() {
  const [loading, setLoading] = useState(true);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [activeProfile, setActiveProfile] = useState<any>(null);
  const hasUnsavedProfileEdits = useRef(false);
  const hasUnsavedAutopilotEdits = useRef(false);
  const [autopilotState, setAutopilotState] = useState<AutopilotState>(DEFAULT_AUTOPILOT_STATE);
  const autopilotStateRef = useRef<AutopilotState>(DEFAULT_AUTOPILOT_STATE);
  autopilotStateRef.current = autopilotState;
  const activeProfileRef = useRef<any>(null);
  activeProfileRef.current = activeProfile;
  const autopilotAutoSaveTimer = useRef<NodeJS.Timeout | null>(null);
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'pending' | 'saving' | 'saved'>('idle');
  const [autopilotDirty, setAutopilotDirty] = useState(false);
  const [togglingSlot, setTogglingSlot] = useState<AutopilotSlotKey | null>(null);
  const [savingAutopilot, setSavingAutopilot] = useState(false);
  const [autopilotControl, setAutopilotControl] = useState<AutopilotControlStore>({
    masterMode: 'auto',
    strategy: 'vpd_smart',
    pauseUntil: null,
    pauseReason: null,
    manualOverrideMinutes: 30,
    nightQuietMode: false,
    staleSensorTimeoutMin: 40,
    photoperiodShellyId: 'shellyplus1-8813bf9f8878',
    photoperiodShellyName: null,
    vpdConfig: { ...DEFAULT_VPD_SMART_CONFIG },
    compressorGuard: {
      lastOffAt: null,
      lastOnAt: null,
      dryAirLatch: false,
      recentStarts: [],
    },
    lastDecision: null,
    updatedAt: '',
  });
  const [savingControl, setSavingControl] = useState(false);
  const [showVpdAdvanced, setShowVpdAdvanced] = useState(false);
  const [shellySwitches, setShellySwitches] = useState<
    Array<{ deviceId: string; name: string; type: string; online: boolean; output: boolean | null; lastSeenAt: string | null }>
  >([]);
  const [photoperiodInfo, setPhotoperiodInfo] = useState<{
    deviceId: string;
    name: string;
    online: boolean;
    output: boolean | null;
    isLightOn: boolean;
    source: string;
    lastSeenAt: string | null;
  } | null>(null);
  const [refreshingPhotoperiod, setRefreshingPhotoperiod] = useState(false);
  const [expandedSlots, setExpandedSlots] = useState<Record<AutopilotSlotKey, boolean>>({
    cool: false,
    heat: false,
    dry: false,
    off: false,
  });
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  const advancedInitDone = useRef(false);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [rules, setRules] = useState<any[]>([]);
  const [commands, setCommands] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [latestTelemetry, setLatestTelemetry] = useState<any>(null);
  const [isLightOn, setIsLightOn] = useState<boolean>(true);
  const [equipmentStates, setEquipmentStates] = useState<Record<string, EquipmentRuntimeState>>({});
  const [executingSequence, setExecutingSequence] = useState<ExecutingSequenceState | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  // Modal Nuevo Perfil de Consignas
  const [isNewProfileOpen, setIsNewProfileOpen] = useState(false);
  const [autoCalcNewProfileVpd, setAutoCalcNewProfileVpd] = useState(true);
  const [newProfileForm, setNewProfileForm] = useState<ProfilePreset & { name: string }>({
    ...PROFILE_PRESETS[1],
    name: 'Floración Temprana',
  });

  const calcLeafVpdKpa = (tC: number, rh: number): number | null => {
    if (!Number.isFinite(tC) || !Number.isFinite(rh)) return null;
    const leafTemp = tC - 1.5;
    const svpLeaf = 0.61078 * Math.exp((17.27 * leafTemp) / (leafTemp + 237.3));
    const svpAir = 0.61078 * Math.exp((17.27 * tC) / (tC + 237.3));
    const avpAir = svpAir * (rh / 100);
    return Math.max(0.05, Number((svpLeaf - avpAir).toFixed(2)));
  };

  const applyVpdAutoCalc = (form: ProfilePreset & { name: string }): ProfilePreset & { name: string } => {
    const dMin = calcLeafVpdKpa(form.day_temp_min, form.day_humidity_max);
    const dMax = calcLeafVpdKpa(form.day_temp_max, form.day_humidity_min);
    const nMin = calcLeafVpdKpa(form.night_temp_min, form.night_humidity_max);
    const nMax = calcLeafVpdKpa(form.night_temp_max, form.night_humidity_min);
    return {
      ...form,
      ...(dMin !== null ? { day_vpd_min: dMin } : {}),
      ...(dMax !== null ? { day_vpd_max: Math.max(dMin ?? 0, dMax) } : {}),
      ...(nMin !== null ? { night_vpd_min: nMin } : {}),
      ...(nMax !== null ? { night_vpd_max: Math.max(nMin ?? 0, nMax) } : {}),
    };
  };

  const updateNewProfileField = (patch: Partial<ProfilePreset & { name: string }>, recalculateVpd = false) => {
    setNewProfileForm(prev => {
      const merged = { ...prev, ...patch };
      if (recalculateVpd && autoCalcNewProfileVpd) {
        return applyVpdAutoCalc(merged);
      }
      return merged;
    });
  };

  // Modal Crear / Editar Regla Avanzada
  const [isRuleModalOpen, setIsRuleModalOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState({ ...DEFAULT_RULE_FORM });

  const fetchData = async () => {
    try {
      const [res, stateRes] = await Promise.all([
        fetch('/api/iot/climate-automation', { cache: 'no-store' }),
        fetch('/api/iot/mqtt_publish', { cache: 'no-store' }),
      ]);
      const data = await res.json();
      if (data.success) {
        setProfiles(data.profiles || []);
        const active = data.profiles?.find((p: any) => p.is_active) || data.profiles?.[0] || null;
        if (!hasUnsavedProfileEdits.current) {
          setActiveProfile(active);
        }
        const fetchedRules = data.rules || [];
        const fetchedCmds = data.commands || [];
        setRules(fetchedRules);
        setCommands(fetchedCmds);
        if (!hasUnsavedAutopilotEdits.current) {
          setAutopilotState(hydrateAutopilotFromServer(fetchedRules, fetchedCmds).state);
        }
        if (data.autopilotControl) {
          setAutopilotControl({
            ...data.autopilotControl,
            strategy: data.autopilotControl.strategy === 'classic_rules' ? 'classic_rules' : 'vpd_smart',
            photoperiodShellyId: data.autopilotControl.photoperiodShellyId || 'shellyplus1-8813bf9f8878',
            photoperiodShellyName: data.autopilotControl.photoperiodShellyName ?? null,
            vpdConfig: { ...DEFAULT_VPD_SMART_CONFIG, ...(data.autopilotControl.vpdConfig || {}) },
          });
        }
        if (Array.isArray(data.shellySwitches)) {
          setShellySwitches(data.shellySwitches);
        }
        if (data.photoperiodInfo) {
          setPhotoperiodInfo(data.photoperiodInfo);
        }
        if (!advancedInitDone.current) {
          advancedInitDone.current = true;
          const { managedRuleIds: mIds } = hydrateAutopilotFromServer(fetchedRules, fetchedCmds);
          const hasActiveAdv = fetchedRules.some((r: any) => !mIds.has(r.id) && r.is_active);
          setShowAdvancedRules(hasActiveAdv);
        }
        setLogs(data.logs || []);
        setLatestTelemetry(data.latestTelemetry || null);
        if (typeof data.isLightOn === 'boolean') {
          setIsLightOn(data.isLightOn);
        }
        setNowTickMs(Date.now());
      }
      const stateData = await stateRes.json();
      if (stateData.success) {
        if (stateData.equipmentStates) setEquipmentStates(stateData.equipmentStates);
        setExecutingSequence(stateData.executingSequence || null);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 15000);
    return () => clearInterval(interval);
  }, []);

  const updateActiveProfileField = (patch: Record<string, any>) => {
    hasUnsavedProfileEdits.current = true;
    setActiveProfile((prev: any) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleSaveProfile = async (updatedProfile: any) => {
    setSaving(true);
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_profile', profile: updatedProfile }),
      });
      const data = await res.json();
      if (data.success) {
        hasUnsavedProfileEdits.current = false;
        setStatusMsg("Consignas actualizadas. Todas las reglas vinculadas ya están usando estos nuevos límites.");
        setTimeout(() => setStatusMsg(""), 4000);
        fetchData();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSaving(false);
    }
  };

  const handleSwitchActiveProfile = async (profileId: string) => {
    if (!profileId || profileId === activeProfile?.id) return;
    setSaving(true);
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_active_profile', profileId }),
      });
      const data = await res.json();
      if (data.success) {
        hasUnsavedProfileEdits.current = false;
        setStatusMsg("Perfil ambiental activado. Las reglas vinculadas aplican automáticamente las nuevas consignas.");
        setTimeout(() => setStatusMsg(""), 4000);
        fetchData();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateProfile = async () => {
    if (!newProfileForm.name.trim()) {
      alert("Ingresa un nombre para el perfil ambiental.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_profile',
          activate: true,
          profile: {
            name: newProfileForm.name.trim(),
            phase: newProfileForm.phase,
            day_temp_min: newProfileForm.day_temp_min,
            day_temp_max: newProfileForm.day_temp_max,
            day_humidity_min: newProfileForm.day_humidity_min,
            day_humidity_max: newProfileForm.day_humidity_max,
            day_vpd_min: newProfileForm.day_vpd_min,
            day_vpd_max: newProfileForm.day_vpd_max,
            night_temp_min: newProfileForm.night_temp_min,
            night_temp_max: newProfileForm.night_temp_max,
            night_humidity_min: newProfileForm.night_humidity_min,
            night_humidity_max: newProfileForm.night_humidity_max,
            night_vpd_min: newProfileForm.night_vpd_min,
            night_vpd_max: newProfileForm.night_vpd_max,
          },
        }),
      });
      const data = await res.json();
      if (data.success) {
        hasUnsavedProfileEdits.current = false;
        setIsNewProfileOpen(false);
        setStatusMsg(`Perfil "${newProfileForm.name}" creado y activado para el cultivo.`);
        setTimeout(() => setStatusMsg(""), 4000);
        fetchData();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (!confirm("¿Eliminar este perfil de consignas secundario?")) return;
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_profile', profileId }),
      });
      const data = await res.json();
      if (data.success) {
        setStatusMsg("Perfil secundario eliminado.");
        setTimeout(() => setStatusMsg(""), 3000);
        fetchData();
      } else {
        alert(data.error || "No se pudo eliminar el perfil.");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleToggleRule = async (ruleId: string, currentStatus: boolean) => {
    try {
      await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_rule', ruleId, isActive: !currentStatus }),
      });
      fetchData();
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!confirm("¿Eliminar esta regla de automatización?")) return;
    try {
      await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_rule', ruleId }),
      });
      fetchData();
    } catch (e) {
      console.error(e);
    }
  };

  const openNewRuleModal = () => {
    setRuleForm({
      ...DEFAULT_RULE_FORM,
      tuyaAction: { ...DEFAULT_INLINE_TUYA },
      priority: Math.max(5, rules.length + 1),
    });
    setIsRuleModalOpen(true);
  };

  const openEditRuleModal = (rule: any) => {
    const matchedCmd = commands.find(c => c.id === rule.command_id) || rule.broadlink_commands;
    const isTuya = Boolean(matchedCmd?.hex_code?.startsWith('TUYA:'));
    const tuyaProps = isTuya ? parseTuyaPropsSafe(matchedCmd.hex_code) || {} : {};
    const cmdMeta = isTuya ? parseJsonSafe(matchedCmd.device_ip) : {};

    setRuleForm({
      id: rule.id || '',
      name: rule.name || '',
      mode: rule.mode || 'both',
      target_parameter: rule.target_parameter || 'temperature',
      condition: rule.condition || 'greater_than',
      threshold_source: rule.threshold_source || 'manual',
      threshold_value: Number.isFinite(Number(rule.threshold_value)) ? Number(rule.threshold_value) : 26.5,
      hysteresis: Number.isFinite(Number(rule.hysteresis)) ? Number(rule.hysteresis) : 1.0,
      cooldown_minutes: Number.isFinite(Number(rule.cooldown_minutes)) ? Number(rule.cooldown_minutes) : 10,
      priority: Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : 10,
      action_type: rule.action_type || 'auto',
      hasSecondary: Boolean(rule.secondary_parameter),
      secondary_parameter: rule.secondary_parameter || 'temperature',
      secondary_condition: rule.secondary_condition || 'gte',
      secondary_threshold_source: rule.secondary_threshold_source || 'profile_min',
      secondary_threshold_value: Number.isFinite(Number(rule.secondary_threshold_value))
        ? Number(rule.secondary_threshold_value)
        : 24,
      actionMode: isTuya ? 'tuya_custom' : 'existing',
      tuyaAction: isTuya
        ? {
            commandId: matchedCmd.id || '',
            power: tuyaProps.Power !== false,
            mode:
              tuyaProps.mode === 'cold' || tuyaProps.mode === 'hot' || tuyaProps.mode === 'wet' || tuyaProps.mode === 'wind'
                ? tuyaProps.mode
                : 'cold',
            thermostatMode:
              cmdMeta.thermostatMode === 'ac_internal' || cmdMeta.thermostatMode === 'shelly_master'
                ? cmdMeta.thermostatMode
                : (tuyaProps.mode === 'cold' && tuyaProps.temp_set === 16) || (tuyaProps.mode === 'hot' && tuyaProps.temp_set === 31)
                ? 'shelly_master'
                : 'ac_internal',
            temp_set: typeof tuyaProps.temp_set === 'number' ? tuyaProps.temp_set : 23,
            windspeed:
              tuyaProps.windspeed === 'low' || tuyaProps.windspeed === 'med' || tuyaProps.windspeed === 'high'
                ? tuyaProps.windspeed
                : 'keep',
            windshakeH: tuyaProps.windshakeH === true ? 'on' : tuyaProps.windshakeH === false ? 'off' : 'keep',
            Sleeping_mode: tuyaProps.Sleeping_mode === true ? 'on' : tuyaProps.Sleeping_mode === false ? 'off' : 'keep',
            timerMinutes:
              tuyaProps.Power === false
                ? Number(tuyaProps.TimerOn || 0) || 0
                : Number(tuyaProps.TimerOff || 0) || 0,
          }
        : { ...DEFAULT_INLINE_TUYA },
      command_id: rule.command_id || '',
      is_active: rule.is_active !== false,
    });
    setIsRuleModalOpen(true);
  };

  const applyServerControlFields = (data: any) => {
    if (data.autopilotControl) {
      setAutopilotControl({
        ...data.autopilotControl,
        strategy: data.autopilotControl.strategy === 'classic_rules' ? 'classic_rules' : 'vpd_smart',
        photoperiodShellyId: data.autopilotControl.photoperiodShellyId || 'shellyplus1-8813bf9f8878',
        photoperiodShellyName: data.autopilotControl.photoperiodShellyName ?? null,
        vpdConfig: { ...DEFAULT_VPD_SMART_CONFIG, ...(data.autopilotControl.vpdConfig || {}) },
      });
    }
    if (typeof data.isLightOn === 'boolean') setIsLightOn(data.isLightOn);
    if (Array.isArray(data.shellySwitches)) setShellySwitches(data.shellySwitches);
    if (data.photoperiodInfo) setPhotoperiodInfo(data.photoperiodInfo);
  };

  const handleSetAutopilotControl = async (payload: Record<string, any>, toastText?: string) => {
    setSavingControl(true);
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_autopilot_control', ...payload }),
      });
      const data = await res.json();
      if (data.success && data.autopilotControl) {
        applyServerControlFields(data);
        setNowTickMs(Date.now());
        if (toastText) {
          setStatusMsg(toastText);
          setTimeout(() => setStatusMsg(''), 3500);
        }
      } else {
        alert(data.error || 'Error actualizando control maestro.');
      }
    } catch (e: any) {
      alert(e.message || 'Error de red en control maestro.');
    } finally {
      setSavingControl(false);
    }
  };

  const handleRefreshPhotoperiodShelly = async () => {
    setRefreshingPhotoperiod(true);
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'refresh_photoperiod_shelly' }),
      });
      const data = await res.json();
      if (data.success) {
        applyServerControlFields(data);
        const info = data.photoperiodInfo;
        const msg = info?.online
          ? `Shelly "${info.name}" verificado en vivo: ${info.output ? 'ENCENDIDO (DÍA)' : 'APAGADO (NOCHE)'}.`
          : `Shelly "${info?.name || 'asignado'}" no respondió por MQTT en este momento.`;
        setStatusMsg(msg);
        setTimeout(() => setStatusMsg(''), 4000);
      } else {
        alert(data.error || 'No se pudo consultar el Shelly.');
      }
    } catch (e: any) {
      alert(e.message || 'Error de red consultando interruptores Shelly.');
    } finally {
      setRefreshingPhotoperiod(false);
    }
  };

  const updateVpdConfigField = (patch: Partial<VpdSmartConfig>, toastText?: string) => {
    const nextCfg: VpdSmartConfig = {
      ...DEFAULT_VPD_SMART_CONFIG,
      ...(autopilotControl.vpdConfig || {}),
      ...patch,
    };
    setAutopilotControl(prev => ({ ...prev, vpdConfig: nextCfg }));
    handleSetAutopilotControl({ vpdConfig: nextCfg }, toastText);
  };

  const scheduleAutopilotAutoSave = () => {
    if (autopilotAutoSaveTimer.current) {
      clearTimeout(autopilotAutoSaveTimer.current);
    }
    setAutoSaveStatus('pending');
    autopilotAutoSaveTimer.current = setTimeout(async () => {
      autopilotAutoSaveTimer.current = null;
      const snapshot = autopilotStateRef.current;
      const profId = activeProfileRef.current?.id || null;
      setAutoSaveStatus('saving');
      try {
        const res = await fetch('/api/iot/climate-automation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'sync_tuya_autopilot',
            profileId: profId,
            hysteresis: snapshot.hysteresis,
            cooldown_minutes: snapshot.cooldown_minutes,
            slots: snapshot.slots,
          }),
        });
        const data = await res.json();
        if (data.success) {
          hasUnsavedAutopilotEdits.current = false;
          setAutopilotDirty(false);
          setAutoSaveStatus('saved');
          setTimeout(() => setAutoSaveStatus(prev => (prev === 'saved' ? 'idle' : prev)), 2500);
          fetchData();
        } else {
          setAutoSaveStatus('idle');
        }
      } catch {
        setAutoSaveStatus('idle');
      }
    }, 900);
  };

  useEffect(() => {
    return () => {
      if (autopilotAutoSaveTimer.current) clearTimeout(autopilotAutoSaveTimer.current);
    };
  }, []);

  const updateAutopilotSlot = (slotKey: AutopilotSlotKey, patch: Partial<AutopilotSlotConfig>) => {
    hasUnsavedAutopilotEdits.current = true;
    setAutopilotDirty(true);
    setAutopilotState(prev => ({
      ...prev,
      slots: {
        ...prev.slots,
        [slotKey]: { ...prev.slots[slotKey], ...patch },
      },
    }));
    scheduleAutopilotAutoSave();
  };

  const handleToggleAutopilotSlot = async (slotKey: AutopilotSlotKey) => {
    if (togglingSlot) return;
    if (autopilotAutoSaveTimer.current) {
      clearTimeout(autopilotAutoSaveTimer.current);
      autopilotAutoSaveTimer.current = null;
    }
    const prevEnabled = autopilotState.slots[slotKey].enabled;
    const nextEnabled = !prevEnabled;
    const slotLabels: Record<AutopilotSlotKey, string> = {
      cool: 'Modo Frío (P1)',
      heat: 'Modo Calor (P2)',
      dry: 'Modo Deshumidificar (P3)',
      off: 'Apagar Aire (P4)',
    };

    setTogglingSlot(slotKey);
    setAutopilotState(prev => ({
      ...prev,
      slots: {
        ...prev.slots,
        [slotKey]: { ...prev.slots[slotKey], enabled: nextEnabled },
      },
    }));

    try {
      const matchedRule = rules.find(r => getRuleAutopilotSlot(r, commands) === slotKey);
      if (matchedRule?.id) {
        const res = await fetch('/api/iot/climate-automation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'toggle_rule', ruleId: matchedRule.id, isActive: nextEnabled }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'No se pudo actualizar el estado en la base de datos.');
        setRules(prev =>
          prev.map(r => (r.id === matchedRule.id ? { ...r, is_active: nextEnabled } : r))
        );
      } else {
        const nextSlots = {
          ...autopilotState.slots,
          [slotKey]: { ...autopilotState.slots[slotKey], enabled: nextEnabled },
        };
        const res = await fetch('/api/iot/climate-automation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'sync_tuya_autopilot',
            profileId: activeProfile?.id || null,
            hysteresis: autopilotState.hysteresis,
            cooldown_minutes: autopilotState.cooldown_minutes,
            slots: nextSlots,
          }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'No se pudo guardar el piloto automático.');
        hasUnsavedAutopilotEdits.current = false;
        setAutopilotDirty(false);
      }

      setStatusMsg(
        `${slotLabels[slotKey]} ${nextEnabled ? 'activado' : 'pausado'} en el servidor.`
      );
      setTimeout(() => setStatusMsg(''), 3500);
      await fetchData();
    } catch (e: any) {
      setAutopilotState(prev => ({
        ...prev,
        slots: {
          ...prev.slots,
          [slotKey]: { ...prev.slots[slotKey], enabled: prevEnabled },
        },
      }));
      alert(e.message || 'Error al cambiar el estado de la consigna.');
    } finally {
      setTogglingSlot(null);
    }
  };

  const handleSyncAutopilot = async () => {
    if (autopilotAutoSaveTimer.current) {
      clearTimeout(autopilotAutoSaveTimer.current);
      autopilotAutoSaveTimer.current = null;
    }
    setSavingAutopilot(true);
    setAutoSaveStatus('saving');
    try {
      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync_tuya_autopilot',
          profileId: activeProfile?.id || null,
          hysteresis: autopilotState.hysteresis,
          cooldown_minutes: autopilotState.cooldown_minutes,
          slots: autopilotState.slots,
        }),
      });
      const data = await res.json();
      if (data.success) {
        hasUnsavedAutopilotEdits.current = false;
        setAutopilotDirty(false);
        setAutoSaveStatus('saved');
        setTimeout(() => setAutoSaveStatus(prev => (prev === 'saved' ? 'idle' : prev)), 2500);
        setStatusMsg('Piloto automático 4-en-1 del Aire Portátil sincronizado con tus Consignas Shelly H&T.');
        setTimeout(() => setStatusMsg(''), 4500);
        fetchData();
      } else {
        setAutoSaveStatus('idle');
        alert(data.error || 'Error guardando piloto automático.');
      }
    } catch (e: any) {
      setAutoSaveStatus('idle');
      alert(e.message || 'Error de red guardando piloto automático.');
    } finally {
      setSavingAutopilot(false);
    }
  };

  const applyRuleTemplate = (tpl: 'cool' | 'heat' | 'dry' | 'off') => {
    if (tpl === 'cool') {
      setRuleForm(prev => ({
        ...prev,
        name: prev.id ? prev.name : 'Modo Frío (Sobre Máx Temperatura)',
        mode: 'both',
        priority: 1,
        target_parameter: 'temperature',
        threshold_source: 'profile_max',
        condition: 'greater_than',
        action_type: 'activate',
        hasSecondary: false,
      }));
    } else if (tpl === 'heat') {
      setRuleForm(prev => ({
        ...prev,
        name: prev.id ? prev.name : 'Modo Calor (Bajo Mín Temperatura)',
        mode: 'both',
        priority: 2,
        target_parameter: 'temperature',
        threshold_source: 'profile_min',
        condition: 'less_than',
        action_type: 'activate',
        hasSecondary: false,
      }));
    } else if (tpl === 'dry') {
      setRuleForm(prev => ({
        ...prev,
        name: prev.id ? prev.name : 'Deshumidificar (Humedad Alta sin Frío)',
        mode: 'both',
        priority: 3,
        target_parameter: 'humidity',
        threshold_source: 'profile_max',
        condition: 'greater_than',
        action_type: 'activate',
        hasSecondary: true,
        secondary_parameter: 'temperature',
        secondary_condition: 'gte',
        secondary_threshold_source: 'profile_min',
      }));
    } else if (tpl === 'off') {
      setRuleForm(prev => ({
        ...prev,
        name: prev.id ? prev.name : 'Apagar Equipo al Volver a Consigna',
        mode: 'both',
        priority: 4,
        target_parameter: 'all_climate',
        threshold_source: 'profile_in_range',
        condition: 'less_than',
        hysteresis: 1.0,
        action_type: 'deactivate',
        hasSecondary: false,
      }));
    }
  };

  const handleSaveRule = async () => {
    if (!ruleForm.name.trim()) {
      alert("Por favor completa el nombre descriptivo de la regla.");
      return;
    }
    if (ruleForm.actionMode === 'existing' && !ruleForm.command_id) {
      alert("Por favor selecciona un comando o secuencia.");
      return;
    }

    // Calcular fallback numérico para threshold_value (columna NOT NULL)
    let fallbackThreshold = Number(ruleForm.threshold_value);
    const activeMode: 'day' | 'night' = isLightOn ? 'day' : 'night';
    if (ruleForm.threshold_source === 'profile_max') {
      const bound = getProfileBound(activeProfile, activeMode, ruleForm.target_parameter, 'max');
      if (bound !== null) fallbackThreshold = bound;
    } else if (ruleForm.threshold_source === 'profile_min') {
      const bound = getProfileBound(activeProfile, activeMode, ruleForm.target_parameter, 'min');
      if (bound !== null) fallbackThreshold = bound;
    } else if (ruleForm.threshold_source === 'profile_in_range') {
      const refParam = ruleForm.target_parameter === 'all_climate' ? 'temperature' : ruleForm.target_parameter;
      const bound = getProfileBound(activeProfile, activeMode, refParam, 'max');
      if (bound !== null) fallbackThreshold = bound;
    }

    let fallbackSecondary = ruleForm.hasSecondary ? Number(ruleForm.secondary_threshold_value) : null;
    if (ruleForm.hasSecondary) {
      if (ruleForm.secondary_threshold_source === 'profile_max') {
        const b = getProfileBound(activeProfile, activeMode, ruleForm.secondary_parameter, 'max');
        if (b !== null) fallbackSecondary = b;
      } else if (ruleForm.secondary_threshold_source === 'profile_min') {
        const b = getProfileBound(activeProfile, activeMode, ruleForm.secondary_parameter, 'min');
        if (b !== null) fallbackSecondary = b;
      }
    }

    let tuyaActionPayload: any = undefined;
    if (ruleForm.actionMode === 'tuya_custom') {
      const ta = ruleForm.tuyaAction;
      const props: Record<string, any> = ta.power
        ? {
            Power: true,
            mode: ta.mode,
            ...(ta.mode === 'cold' || ta.mode === 'hot'
              ? {
                  temp_set:
                    ta.thermostatMode === 'shelly_master'
                      ? ta.mode === 'cold'
                        ? 16
                        : 31
                      : ta.temp_set,
                }
              : {}),
            ...(ta.windspeed !== 'keep' ? { windspeed: ta.windspeed } : {}),
            ...(ta.windshakeH !== 'keep' ? { windshakeH: ta.windshakeH === 'on' } : {}),
            ...(ta.Sleeping_mode !== 'keep' ? { Sleeping_mode: ta.Sleeping_mode === 'on' } : {}),
            ...(ta.timerMinutes > 0 ? { TimerOff: ta.timerMinutes } : {}),
          }
        : {
            Power: false,
            ...(ta.timerMinutes > 0 ? { TimerOn: ta.timerMinutes } : {}),
          };

      tuyaActionPayload = {
        commandId: ta.commandId || undefined,
        name: `Aire Portátil — ${ruleForm.name.trim()}`,
        properties: props,
        thermostatMode:
          ta.power && (ta.mode === 'cold' || ta.mode === 'hot') ? ta.thermostatMode : undefined,
      };
    }

    setSaving(true);
    try {
      const payloadRule: any = {
        profile_id: activeProfile?.id || null,
        name: ruleForm.name.trim(),
        mode: ruleForm.mode,
        target_parameter: ruleForm.target_parameter,
        condition: ruleForm.condition,
        threshold_source: ruleForm.threshold_source,
        threshold_value: Number.isFinite(fallbackThreshold) ? fallbackThreshold : 0,
        hysteresis: Number(ruleForm.hysteresis) || 0,
        cooldown_minutes: Number(ruleForm.cooldown_minutes) || 10,
        priority: Number(ruleForm.priority) || 10,
        action_type:
          ruleForm.actionMode === 'tuya_custom'
            ? ruleForm.tuyaAction.power
              ? 'activate'
              : 'deactivate'
            : ruleForm.action_type,
        secondary_parameter: ruleForm.hasSecondary ? ruleForm.secondary_parameter : null,
        secondary_condition: ruleForm.hasSecondary ? ruleForm.secondary_condition : null,
        secondary_threshold_source: ruleForm.hasSecondary ? ruleForm.secondary_threshold_source : 'manual',
        secondary_threshold_value: fallbackSecondary,
        command_id: ruleForm.actionMode === 'existing' ? ruleForm.command_id : (ruleForm.tuyaAction.commandId || null),
        is_active: ruleForm.is_active,
      };
      if (ruleForm.id) {
        payloadRule.id = ruleForm.id;
      }

      const res = await fetch('/api/iot/climate-automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_rule',
          rule: payloadRule,
          tuyaAction: tuyaActionPayload,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setIsRuleModalOpen(false);
        setRuleForm({ ...DEFAULT_RULE_FORM, tuyaAction: { ...DEFAULT_INLINE_TUYA } });
        setStatusMsg(payloadRule.id ? "Regla actualizada con éxito." : "Regla creada y vinculada al motor climático.");
        setTimeout(() => setStatusMsg(""), 3500);
        fetchData();
      } else {
        alert(data.error || "Error guardando regla.");
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSaving(false);
    }
  };

  const { managedRuleIds } = hydrateAutopilotFromServer(rules, commands);
  const advancedRules = rules.filter(r => !managedRuleIds.has(r.id));
  const autopilotActiveCount = (['cool', 'heat', 'dry', 'off'] as AutopilotSlotKey[]).filter(
    k => autopilotState.slots[k].enabled
  ).length;
  const otherEquipmentKeys = Array.from(
    new Set([
      ...Object.keys(equipmentStates).filter(eq => eq !== 'Aire Portátil'),
      ...(executingSequence?.equipment && executingSequence.equipment !== 'Aire Portátil'
        ? [executingSequence.equipment]
        : []),
    ])
  );

  const linkedRulesCount = rules.filter(
    r =>
      r.is_active &&
      ((r.threshold_source && r.threshold_source !== 'manual') ||
        (r.secondary_parameter && r.secondary_threshold_source && r.secondary_threshold_source !== 'manual'))
  ).length;

  if (loading) {
    return (
      <div className="p-8 text-center text-neutral-400">
        <RefreshCw className="w-8 h-8 animate-spin mx-auto mb-2 text-emerald-500" />
        Cargando sistema de automatización climática...
      </div>
    );
  }

  const primaryModalPreview = describeCondition(
    ruleForm.target_parameter,
    ruleForm.condition,
    ruleForm.threshold_source,
    ruleForm.threshold_value,
    ruleForm.hysteresis,
    activeProfile
  );
  const secondaryModalPreview = ruleForm.hasSecondary
    ? describeCondition(
        ruleForm.secondary_parameter,
        ruleForm.secondary_condition,
        ruleForm.secondary_threshold_source,
        ruleForm.secondary_threshold_value,
        0,
        activeProfile
      )
    : null;

  return (
    <div className="space-y-6">
      {/* HEADER DE ESTADO EN VIVO */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* FOTOPERIODO SHELLY */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-col justify-between gap-2.5 shadow-lg">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-neutral-400 uppercase tracking-wider">Fotoperiodo (Shelly)</span>
                <button
                  type="button"
                  onClick={handleRefreshPhotoperiodShelly}
                  disabled={refreshingPhotoperiod || savingControl}
                  title="Verificar estado real ON/OFF de todos los interruptores Shelly ahora"
                  className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-300 disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingPhotoperiod ? 'animate-spin text-emerald-400' : ''}`} />
                </button>
              </div>
              <div className="flex items-center gap-2 mt-1">
                {isLightOn ? (
                  <>
                    <Sun className="w-5 h-5 text-amber-400 animate-pulse shrink-0" />
                    <span className="text-lg font-bold text-white leading-tight">DÍA (Luces ON)</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-5 h-5 text-indigo-400 animate-pulse shrink-0" />
                    <span className="text-lg font-bold text-white leading-tight">NOCHE (Luces OFF)</span>
                  </>
                )}
              </div>
              <span className="text-[11px] text-neutral-500 mt-0.5 block">
                Usando consignas de {isLightOn ? 'DÍA' : 'NOCHE'}
              </span>
            </div>
            <div className={`w-9 h-9 rounded-full flex items-center justify-center border shrink-0 ${
              isLightOn
                ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'
            }`}>
              <Zap className="w-4 h-4" />
            </div>
          </div>

          <div className="pt-2 border-t border-neutral-800/80 space-y-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span className={photoperiodInfo?.online ? 'text-emerald-300 font-medium truncate' : 'text-red-300 font-medium truncate'}>
                {photoperiodInfo?.online
                  ? `🟢 Conectado · ${photoperiodInfo.name} (${photoperiodInfo.output ? 'ON' : 'OFF'})`
                  : `🔴 Sin respuesta · ${photoperiodInfo?.name || autopilotControl.photoperiodShellyId}`}
              </span>
            </div>
            <select
              value={autopilotControl.photoperiodShellyId}
              disabled={savingControl || refreshingPhotoperiod}
              onChange={e =>
                handleSetAutopilotControl(
                  { photoperiodShellyId: e.target.value },
                  'Interruptor Shelly de fotoperíodo actualizado y verificado.'
                )
              }
              title="Seleccionar interruptor Shelly que define Día/Noche"
              className="w-full bg-neutral-950 border border-neutral-800 hover:border-neutral-700 rounded-lg px-2 py-1 text-[11px] text-neutral-200 focus:outline-none focus:border-emerald-500"
            >
              {(shellySwitches.length > 0
                ? shellySwitches
                : [
                    {
                      deviceId: autopilotControl.photoperiodShellyId,
                      name: photoperiodInfo?.name || autopilotControl.photoperiodShellyName || autopilotControl.photoperiodShellyId,
                      type: 'shelly_1plus',
                      online: Boolean(photoperiodInfo?.online),
                      output: photoperiodInfo?.output ?? null,
                      lastSeenAt: null,
                    },
                  ]
              ).map(sw => (
                <option key={sw.deviceId} value={sw.deviceId}>
                  {sw.online
                    ? `🟢 ${sw.name} — ${sw.output === true ? 'ON (En línea)' : sw.output === false ? 'OFF (En línea)' : 'En línea'}`
                    : `⚪ ${sw.name} — Offline`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* TEMPERATURA ACTUAL */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex items-center justify-between shadow-lg">
          <div>
            <span className="text-xs font-semibold text-neutral-400 uppercase tracking-wider block">Temp (Shelly H&T)</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-white">
                {latestTelemetry?.temperature_c !== undefined ? `${latestTelemetry.temperature_c.toFixed(1)}°C` : '--'}
              </span>
            </div>
            <span className="text-[11px] text-emerald-400 mt-1 block">
              Consigna ({isLightOn ? 'Día' : 'Noche'}): {isLightOn
                ? `${activeProfile?.day_temp_min}° - ${activeProfile?.day_temp_max}°C`
                : `${activeProfile?.night_temp_min}° - ${activeProfile?.night_temp_max}°C`}
            </span>
          </div>
          <div className="w-10 h-10 rounded-full bg-orange-500/10 flex items-center justify-center text-orange-400 border border-orange-500/20">
            <Thermometer className="w-5 h-5" />
          </div>
        </div>

        {/* HUMEDAD RELATIVA */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex items-center justify-between shadow-lg">
          <div>
            <span className="text-xs font-semibold text-neutral-400 uppercase tracking-wider block">Humedad Relativa</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-white">
                {latestTelemetry?.humidity_percent !== undefined ? `${latestTelemetry.humidity_percent.toFixed(0)}%` : '--'}
              </span>
            </div>
            <span className="text-[11px] text-emerald-400 mt-1 block">
              Consigna ({isLightOn ? 'Día' : 'Noche'}): {isLightOn
                ? `${activeProfile?.day_humidity_min}% - ${activeProfile?.day_humidity_max}%`
                : `${activeProfile?.night_humidity_min}% - ${activeProfile?.night_humidity_max}%`}
            </span>
          </div>
          <div className="w-10 h-10 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-400 border border-blue-500/20">
            <Droplets className="w-5 h-5" />
          </div>
        </div>

        {/* VPD FOLIAR */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex items-center justify-between shadow-lg">
          <div>
            <span className="text-xs font-semibold text-neutral-400 uppercase tracking-wider block">VPD Foliar</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-emerald-400">
                {latestTelemetry?.vpd_leaf_kpa !== undefined ? `${latestTelemetry.vpd_leaf_kpa.toFixed(2)} kPa` : '--'}
              </span>
            </div>
            <span className="text-[11px] text-neutral-400 mt-1 block">
              Rango ({isLightOn ? 'Día' : 'Noche'}): {isLightOn
                ? `${activeProfile?.day_vpd_min} - ${activeProfile?.day_vpd_max} kPa`
                : `${activeProfile?.night_vpd_min} - ${activeProfile?.night_vpd_max} kPa`}
            </span>
          </div>
          <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-400 border border-emerald-500/20">
            <Activity className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* BARRA MAESTRA DEL PILOTO + MONITOR DE DECISIÓN EN VIVO */}
      {(() => {
        const pauseUntilMs = autopilotControl.pauseUntil
          ? new Date(autopilotControl.pauseUntil).getTime()
          : 0;
        const isPausedActive = autopilotControl.masterMode === 'paused' && pauseUntilMs > nowTickMs;
        const remainingPauseMin = isPausedActive
          ? Math.max(1, Math.ceil((pauseUntilMs - nowTickMs) / 60000))
          : 0;
        const dec = autopilotControl.lastDecision;
        const isVpdSmart = autopilotControl.strategy !== 'classic_rules';
        const needSafetyP4Alert =
          !isVpdSmart &&
          !autopilotState.slots.off.enabled &&
          ((autopilotState.slots.cool.enabled && autopilotState.slots.cool.thermostatMode === 'shelly_master') ||
            (autopilotState.slots.heat.enabled && autopilotState.slots.heat.thermostatMode === 'shelly_master'));

        const decColorClass =
          dec?.status === 'offline' || dec?.status === 'safety_cutoff' || dec?.status === 'water_full'
            ? 'bg-red-950/50 border-red-700/60 text-red-200'
            : dec?.status === 'dry_air_warning'
            ? 'bg-amber-950/50 border-amber-600/60 text-amber-200'
            : dec?.status === 'cooldown' || dec?.status === 'paused' || dec?.status === 'manual'
            ? 'bg-amber-950/40 border-amber-700/50 text-amber-200'
            : dec?.status === 'active'
            ? 'bg-cyan-950/40 border-cyan-700/50 text-cyan-200'
            : dec?.status === 'in_range'
            ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-200'
            : 'bg-neutral-950/70 border-neutral-800 text-neutral-300';

        return (
          <div className="space-y-3">
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 shadow-xl space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 mr-1">
                    Modo del Piloto:
                  </span>
                  <button
                    type="button"
                    disabled={savingControl}
                    onClick={() =>
                      handleSetAutopilotControl(
                        { masterMode: 'auto' },
                        'Piloto automático en modo AUTOMÁTICO.'
                      )
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 transition-all ${
                      autopilotControl.masterMode === 'auto' && !isPausedActive
                        ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 shadow-sm'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    <Play className="w-3.5 h-3.5" />
                    Automático
                  </button>

                  {([30, 60, 120] as const).map(mins => (
                    <button
                      key={mins}
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        handleSetAutopilotControl(
                          { masterMode: 'paused', pauseMinutes: mins },
                          `Piloto automático pausado por ${mins < 60 ? `${mins} min` : `${mins / 60}h`}.`
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 transition-all ${
                        isPausedActive && remainingPauseMin <= mins && remainingPauseMin > (mins === 30 ? 0 : mins === 60 ? 30 : 60)
                          ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                          : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Pause className="w-3 h-3" />
                      {mins < 60 ? `${mins}m` : `${mins / 60}h`}
                    </button>
                  ))}

                  <button
                    type="button"
                    disabled={savingControl}
                    onClick={() =>
                      handleSetAutopilotControl(
                        { masterMode: 'manual' },
                        'Piloto automático en modo MANUAL (solo control directo).'
                      )
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 transition-all ${
                      autopilotControl.masterMode === 'manual'
                        ? 'bg-red-600/25 border-red-500 text-red-200'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    <Hand className="w-3.5 h-3.5" />
                    Manual
                  </button>
                </div>

                {(isPausedActive || autopilotControl.masterMode === 'manual') && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-amber-300 bg-amber-950/60 border border-amber-700/50 px-2.5 py-1 rounded-full">
                      {autopilotControl.masterMode === 'manual'
                        ? 'Manual Permanente'
                        : autopilotControl.pauseReason === 'manual_override'
                        ? `✋ Override manual: retoma en ${remainingPauseMin} min`
                        : `⏸️ En pausa: retoma en ${remainingPauseMin} min`}
                    </span>
                    <button
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        handleSetAutopilotControl(
                          { masterMode: 'auto' },
                          'Piloto automático retomado ahora.'
                        )
                      }
                      className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                    >
                      Retomar Auto ahora
                    </button>
                  </div>
                )}
              </div>

              {/* MONITOR DE DECISIÓN DEL MOTOR EN VIVO */}
              <div className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${decColorClass}`}>
                <div className="min-w-0">
                  <div className="font-bold flex items-center gap-2">
                    <Bot className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      {dec?.headline || 'Motor en espera de nueva lectura del Shelly H&T'}
                    </span>
                  </div>
                  {dec?.detail && <div className="text-[11px] opacity-85 mt-0.5 ml-6">{dec.detail}</div>}
                </div>
                <div className="flex items-center gap-2 text-[11px] opacity-80 shrink-0 ml-6 sm:ml-0">
                  {dec?.deviceOnline === false && (
                    <span className="px-2 py-0.5 rounded bg-red-900/70 text-red-200 font-bold">AC Offline</span>
                  )}
                  {dec?.evaluatedAt && <span>{formatRelativeTimeAr(dec.evaluatedAt)}</span>}
                </div>
              </div>
            </div>

            {needSafetyP4Alert && (
              <div className="bg-amber-950/50 border border-amber-600/60 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-200 text-xs shadow-lg">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-amber-300">
                      Advertencia de Seguridad: P4 Apagar está PAUSADO
                    </div>
                    <p className="opacity-90 mt-0.5">
                      Tenés Frío o Calor en modo Maestro Shelly H&amp;T (16°C / 31°C). Sin P4 activo, el aire no cortará automáticamente al volver a Consigna.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleAutopilotSlot('off')}
                  disabled={togglingSlot === 'off'}
                  className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shrink-0"
                >
                  Activar P4 Apagar ahora
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* SEMÁFORO VISUAL DE RANGOS (FOTOPERIODO VIGENTE) */}
      {activeProfile && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 shadow-lg space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-300 flex items-center gap-2">
              {isLightOn ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-indigo-400" />
              )}
              Termómetro Visual Shelly H&amp;T vs Consigna Vigente ({isLightOn ? '☀️ DÍA' : '🌙 NOCHE'})
            </span>
            <span className="text-[11px] text-neutral-500">
              {activeProfile.name} • La zona verde marca el objetivo actual
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(
              [
                {
                  label: 'Temperatura',
                  unit: '°C',
                  value: typeof latestTelemetry?.temperature_c === 'number' ? latestTelemetry.temperature_c : null,
                  min: Number(isLightOn ? activeProfile.day_temp_min : activeProfile.night_temp_min),
                  max: Number(isLightOn ? activeProfile.day_temp_max : activeProfile.night_temp_max),
                  spanMin: 12,
                  spanMax: 34,
                  decimals: 1,
                },
                {
                  label: 'Humedad',
                  unit: '%',
                  value: typeof latestTelemetry?.humidity_percent === 'number' ? latestTelemetry.humidity_percent : null,
                  min: Number(isLightOn ? activeProfile.day_humidity_min : activeProfile.night_humidity_min),
                  max: Number(isLightOn ? activeProfile.day_humidity_max : activeProfile.night_humidity_max),
                  spanMin: 25,
                  spanMax: 85,
                  decimals: 0,
                },
                {
                  label: 'VPD Foliar',
                  unit: ' kPa',
                  value: typeof latestTelemetry?.vpd_leaf_kpa === 'number' ? latestTelemetry.vpd_leaf_kpa : null,
                  min: Number(isLightOn ? activeProfile.day_vpd_min : activeProfile.night_vpd_min),
                  max: Number(isLightOn ? activeProfile.day_vpd_max : activeProfile.night_vpd_max),
                  spanMin: 0.4,
                  spanMax: 2.2,
                  decimals: 2,
                },
              ] as const
            ).map(bar => {
              const sMin = Math.min(bar.spanMin, bar.min - (bar.max - bar.min) * 0.5, bar.value ?? bar.min);
              const sMax = Math.max(bar.spanMax, bar.max + (bar.max - bar.min) * 0.5, bar.value ?? bar.max);
              const total = Math.max(0.01, sMax - sMin);
              const leftPct = Math.max(0, Math.min(100, ((bar.min - sMin) / total) * 100));
              const widthPct = Math.max(4, Math.min(100 - leftPct, ((bar.max - bar.min) / total) * 100));
              const markerPct = bar.value !== null ? Math.max(1, Math.min(99, ((bar.value - sMin) / total) * 100)) : null;
              const inRange = bar.value !== null && bar.value >= bar.min && bar.value <= bar.max;
              const diffText =
                bar.value === null
                  ? 'Sin lectura'
                  : inRange
                  ? '✓ En rango'
                  : bar.value > bar.max
                  ? `+${(bar.value - bar.max).toFixed(bar.decimals)}${bar.unit} sobre Máx`
                  : `-${(bar.min - bar.value).toFixed(bar.decimals)}${bar.unit} bajo Mín`;

              return (
                <div key={bar.label} className="bg-neutral-950/70 border border-neutral-800 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-neutral-300">{bar.label}</span>
                    <span
                      className={`font-semibold text-[11px] px-2 py-0.5 rounded-full ${
                        bar.value === null
                          ? 'bg-neutral-800 text-neutral-400'
                          : inRange
                          ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-700/50'
                          : 'bg-amber-950/70 text-amber-300 border border-amber-700/50'
                      }`}
                    >
                      {diffText}
                    </span>
                  </div>
                  <div className="relative h-3 rounded-full bg-neutral-900 border border-neutral-800 overflow-visible">
                    <div
                      className="absolute top-0 bottom-0 rounded-full bg-emerald-500/35 border border-emerald-500/60"
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    />
                    {markerPct !== null && (
                      <div
                        className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full border-2 border-neutral-950 shadow ${
                          inRange ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                        style={{ left: `${markerPct}%` }}
                        title={`${bar.value?.toFixed(bar.decimals)}${bar.unit}`}
                      />
                    )}
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-neutral-500">
                    <span>Mín: {bar.min}{bar.unit}</span>
                    <span className="text-white font-bold">
                      Actual: {bar.value !== null ? `${bar.value.toFixed(bar.decimals)}${bar.unit}` : '--'}
                    </span>
                    <span>Máx: {bar.max}{bar.unit}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* CONTROL EN VIVO: AIRE PORTÁTIL WI-FI (TUYA / SMARTLIFE) */}
      <TuyaAcPanel onStateChanged={fetchData} />

      {/* ESTADO ACTIVO DE OTROS EQUIPOS (IR BROADLINK) */}
      {otherEquipmentKeys.length > 0 && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <span className="text-xs font-semibold text-neutral-300 uppercase tracking-wider flex items-center gap-2">
              <Cpu className="w-4 h-4 text-emerald-400" />
              Estado Activo de Otros Equipos (IR Broadlink)
            </span>
            <span className="text-[11px] text-neutral-500">
              Última secuencia o comando aplicado por equipo
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {otherEquipmentKeys.map(eq => {
              const st = equipmentStates[eq];
              const isExec = executingSequence?.equipment === eq;
              const isOn = st?.powerState === 'on';

              return (
                <div
                  key={eq}
                  className={`rounded-lg p-3 border flex items-center justify-between gap-3 ${
                    isExec
                      ? 'bg-amber-950/25 border-amber-500/50'
                      : isOn
                      ? 'bg-emerald-950/25 border-emerald-600/50'
                      : 'bg-neutral-950/60 border-neutral-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-white truncate">{eq}</span>
                      {isExec ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          Paso {executingSequence?.currentStep}/{executingSequence?.totalSteps}
                        </span>
                      ) : isOn ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          {st?.isSequence ? 'SECUENCIA ACTIVA' : 'ON'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-neutral-800 text-neutral-400 border border-neutral-700">
                          OFF
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-neutral-300 font-medium truncate mt-1">
                      {isExec
                        ? executingSequence?.commandName
                        : st?.activeCommandName || (isOn ? 'Encendido' : 'Apagado')}
                    </div>
                    {st && !isExec && (
                      <div className="text-[10px] text-neutral-500 flex items-center gap-1.5 mt-0.5">
                        {st.source === 'automation' ? (
                          <span className="inline-flex items-center gap-1 text-purple-300">
                            <Bot className="w-2.5 h-2.5" /> {st.ruleName || 'Auto'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-neutral-400">
                            <User className="w-2.5 h-2.5" /> Manual
                          </span>
                        )}
                        <span>• {formatRelativeTimeAr(st.updatedAt)}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="p-3 bg-emerald-950/40 border border-emerald-800/60 rounded-xl text-emerald-300 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* CONSIGNAS AMBIENTALES: DÍA VS NOCHE */}
      {activeProfile && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl">
          <div className="flex flex-col lg:flex-row lg:justify-between lg:items-center gap-4 mb-6 border-b border-neutral-800 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-xl font-bold text-white flex items-center gap-2">
                  <Sliders className="w-5 h-5 text-emerald-400" />
                  Consignas Ambientales: {activeProfile.name}
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                    linkedRulesCount > 0
                      ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50'
                      : 'bg-neutral-800 text-neutral-400 border-neutral-700'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {linkedRulesCount} {linkedRulesCount === 1 ? 'regla vinculada' : 'reglas vinculadas'} a estas consignas
                </span>
              </div>
              <p className="text-sm text-neutral-400 mt-1">
                Cerebro central Día/Noche: al guardar o cambiar de perfil, las reglas vinculadas actualizan sus umbrales automáticamente.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {profiles.length > 0 && (
                <select
                  value={activeProfile.id}
                  onChange={e => handleSwitchActiveProfile(e.target.value)}
                  disabled={saving}
                  className="bg-neutral-950 border border-neutral-700 text-white rounded-lg px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                  title="Cambiar perfil ambiental activo"
                >
                  {profiles.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.is_active ? '🟢 ' : ''}
                      {p.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setIsNewProfileOpen(true)}
                className="px-3 py-2 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-blue-300 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Nuevo Perfil
              </button>

              {profiles.length > 1 && (
                <select
                  defaultValue=""
                  onChange={e => {
                    if (e.target.value) {
                      handleDeleteProfile(e.target.value);
                      e.target.value = '';
                    }
                  }}
                  className="bg-neutral-950 border border-neutral-800 text-neutral-400 rounded-lg px-2.5 py-2 text-xs focus:outline-none"
                  title="Eliminar un perfil inactivo"
                >
                  <option value="">Eliminar inactivo...</option>
                  {profiles
                    .filter(p => !p.is_active)
                    .map(p => (
                      <option key={p.id} value={p.id}>
                        🗑️ {p.name}
                      </option>
                    ))}
                </select>
              )}

              <button
                onClick={() => handleSaveProfile(activeProfile)}
                disabled={saving}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-medium transition-all shadow-md flex items-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {saving ? 'Guardando...' : 'Guardar Consignas'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {/* PERFIL DÍA */}
            <div
              className={`bg-neutral-950/60 rounded-xl p-5 border transition-all ${
                isLightOn
                  ? 'border-amber-500/70 ring-1 ring-amber-500/30'
                  : 'border-amber-900/20 opacity-75'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-4 text-amber-400 border-b border-neutral-800/80 pb-2">
                <div className="flex items-center gap-2">
                  <Sun className="w-5 h-5" />
                  <h4 className="font-bold text-base">FOTOPERIODO DÍA (Luces ON)</h4>
                </div>
                {isLightOn && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">
                    ACTIVO AHORA
                  </span>
                )}
              </div>
              <div className="space-y-4">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Temperatura Rango (°C) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.5"
                      value={activeProfile.day_temp_min}
                      onChange={e => updateActiveProfileField({ day_temp_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínima"
                    />
                    <input
                      type="number"
                      step="0.5"
                      value={activeProfile.day_temp_max}
                      onChange={e => updateActiveProfileField({ day_temp_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máxima"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Humedad Relativa Rango (%) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="1"
                      value={activeProfile.day_humidity_min}
                      onChange={e => updateActiveProfileField({ day_humidity_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínima"
                    />
                    <input
                      type="number"
                      step="1"
                      value={activeProfile.day_humidity_max}
                      onChange={e => updateActiveProfileField({ day_humidity_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máxima"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">VPD Foliar Objetivo (kPa) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.05"
                      value={activeProfile.day_vpd_min}
                      onChange={e => updateActiveProfileField({ day_vpd_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínimo"
                    />
                    <input
                      type="number"
                      step="0.05"
                      value={activeProfile.day_vpd_max}
                      onChange={e => updateActiveProfileField({ day_vpd_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máximo"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* PERFIL NOCHE */}
            <div
              className={`bg-neutral-950/60 rounded-xl p-5 border transition-all ${
                !isLightOn
                  ? 'border-indigo-500/70 ring-1 ring-indigo-500/30'
                  : 'border-indigo-900/20 opacity-75'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-4 text-indigo-400 border-b border-neutral-800/80 pb-2">
                <div className="flex items-center gap-2">
                  <Moon className="w-5 h-5" />
                  <h4 className="font-bold text-base">FOTOPERIODO NOCHE (Luces OFF)</h4>
                </div>
                {!isLightOn && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                    ACTIVO AHORA
                  </span>
                )}
              </div>
              <div className="space-y-4">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Temperatura Rango (°C) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.5"
                      value={activeProfile.night_temp_min}
                      onChange={e => updateActiveProfileField({ night_temp_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínima"
                    />
                    <input
                      type="number"
                      step="0.5"
                      value={activeProfile.night_temp_max}
                      onChange={e => updateActiveProfileField({ night_temp_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máxima"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Humedad Relativa Rango (%) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="1"
                      value={activeProfile.night_humidity_min}
                      onChange={e => updateActiveProfileField({ night_humidity_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínima"
                    />
                    <input
                      type="number"
                      step="1"
                      value={activeProfile.night_humidity_max}
                      onChange={e => updateActiveProfileField({ night_humidity_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máxima"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">VPD Foliar Objetivo (kPa) — Mín / Máx</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.05"
                      value={activeProfile.night_vpd_min}
                      onChange={e => updateActiveProfileField({ night_vpd_min: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Mínimo"
                    />
                    <input
                      type="number"
                      step="0.05"
                      value={activeProfile.night_vpd_max}
                      onChange={e => updateActiveProfileField({ night_vpd_max: parseFloat(e.target.value) })}
                      className="bg-neutral-900 border border-neutral-700 rounded px-3 py-1.5 text-white text-sm"
                      placeholder="Máximo"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PILOTO AUTOMÁTICO 4-EN-1 DEL AIRE PORTÁTIL (GOBERNADO POR CONSIGNAS SHELLY H&T) */}
      {activeProfile && (() => {
        const h = Math.max(0, Number(autopilotState.hysteresis) || 0);
        const calcEffRange = (tMin: number, tMax: number, hMin: number, hMax: number) => {
          const effT = Math.min(h, Math.max(0, (tMax - tMin) * 0.45));
          const effH = Math.min(Math.max(2, h * 2), Math.max(0, (hMax - hMin) * 0.45));
          return {
            tLow: Number((tMin + effT).toFixed(1)),
            tHigh: Number((tMax - effT).toFixed(1)),
            hHigh: Number((hMax - effH).toFixed(0)),
          };
        };
        const dayOff = calcEffRange(
          Number(activeProfile.day_temp_min),
          Number(activeProfile.day_temp_max),
          Number(activeProfile.day_humidity_min),
          Number(activeProfile.day_humidity_max)
        );
        const nightOff = calcEffRange(
          Number(activeProfile.night_temp_min),
          Number(activeProfile.night_temp_max),
          Number(activeProfile.night_humidity_min),
          Number(activeProfile.night_humidity_max)
        );
        const fanLabelMap: Record<string, string> = { low: 'Baja', med: 'Media', high: 'Alta', keep: 'Sin cambio' };
        const isVpdSmart = autopilotControl.strategy !== 'classic_rules';
        const vpdCfg = { ...DEFAULT_VPD_SMART_CONFIG, ...(autopilotControl.vpdConfig || {}) };
        const curPhotoperiod: 'day' | 'night' = isLightOn ? 'day' : 'night';
        const vMinTarget = Number(activeProfile[`${curPhotoperiod}_vpd_min`] ?? (isLightOn ? 1.0 : 0.8));
        const vMaxTarget = Number(activeProfile[`${curPhotoperiod}_vpd_max`] ?? (isLightOn ? 1.35 : 1.05));
        const tMinTarget = Number(activeProfile[`${curPhotoperiod}_temp_min`] ?? (isLightOn ? 22 : 18));
        const tMaxTarget = Number(activeProfile[`${curPhotoperiod}_temp_max`] ?? (isLightOn ? 27 : 22));
        const hMaxTarget = Number(activeProfile[`${curPhotoperiod}_humidity_max`] ?? (isLightOn ? 65 : 55));
        const liveVpd = typeof latestTelemetry?.vpd_leaf_kpa === 'number' ? latestTelemetry.vpd_leaf_kpa : null;
        const liveTemp = typeof latestTelemetry?.temperature_c === 'number' ? latestTelemetry.temperature_c : null;
        const liveRh = typeof latestTelemetry?.humidity_percent === 'number' ? latestTelemetry.humidity_percent : null;
        const activeCapabilitiesCount = [vpdCfg.allowCool, vpdCfg.allowDry, vpdCfg.allowHeat, vpdCfg.autoFanSpeed].filter(Boolean).length;

        return (
          <div className="bg-neutral-900 border border-cyan-900/40 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-neutral-800 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-xl font-bold text-white flex items-center gap-2">
                    <Wifi className="w-5 h-5 text-cyan-400" />
                    Piloto Automático: Aire Portátil (Shelly H&amp;T → Tuya Wi-Fi)
                  </h3>
                  {isVpdSmart ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/70 text-emerald-300 border border-emerald-700/60">
                      🌿 Cerebro VPD Activo ({activeCapabilitiesCount}/4 funciones)
                    </span>
                  ) : managedRuleIds.size > 0 ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/60 text-emerald-300 border border-emerald-700/50">
                      🟢 Sincronizado con Consignas ({autopilotActiveCount}/4 modos activos)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-950/60 text-amber-300 border border-amber-700/50">
                      Pendiente de activar — Guardá para vincular al Shelly H&amp;T
                    </span>
                  )}
                  {!isVpdSmart && autoSaveStatus === 'pending' && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-950/50 text-amber-300 border border-amber-700/40">
                      Guardando cambios...
                    </span>
                  )}
                  {!isVpdSmart && autoSaveStatus === 'saving' && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-cyan-950/60 text-cyan-300 border border-cyan-700/40 inline-flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" /> Auto-guardando...
                    </span>
                  )}
                  {!isVpdSmart && autoSaveStatus === 'saved' && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 border border-emerald-700/40">
                      ✓ Guardado automático
                    </span>
                  )}
                </div>
                <p className="text-sm text-neutral-400 mt-1">
                  {isVpdSmart ? (
                    <>
                      Monitorea el <strong className="text-emerald-300">VPD Foliar</strong> del Shelly H&amp;T y coordina{' '}
                      <strong className="text-cyan-300">Frío, Deshumidificar, Calor y Turbina</strong> automáticamente según tu consigna. Guardado instantáneo en 1 clic.
                    </>
                  ) : (
                    <>
                      Cada lectura del <strong className="text-emerald-300">Shelly H&amp;T</strong> evalúa en orden (
                      <strong className="text-cyan-300">P1 Frío → P2 Calor → P3 Deshum → P4 Apagar</strong>). Podés pausar o editar cualquier parámetro con guardado automático.
                    </>
                  )}
                </p>
              </div>

              {/* SELECTOR DE ESTRATEGIA EN 1 CLIC */}
              <div className="inline-flex items-center p-1 rounded-xl bg-neutral-950 border border-neutral-800 shrink-0 self-start xl:self-center">
                <button
                  type="button"
                  disabled={savingControl}
                  onClick={() =>
                    handleSetAutopilotControl(
                      { strategy: 'vpd_smart' },
                      'Piloto cambiado a Modo Inteligente por VPD.'
                    )
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    isVpdSmart
                      ? 'bg-emerald-600/25 border border-emerald-500/70 text-emerald-200 shadow-sm'
                      : 'text-neutral-400 hover:text-white border border-transparent'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  Inteligente por VPD
                </button>
                <button
                  type="button"
                  disabled={savingControl}
                  onClick={() =>
                    handleSetAutopilotControl(
                      { strategy: 'classic_rules' },
                      'Piloto cambiado a Reglas Clásicas P1–P4.'
                    )
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    !isVpdSmart
                      ? 'bg-cyan-600/25 border border-cyan-500/70 text-cyan-200 shadow-sm'
                      : 'text-neutral-400 hover:text-white border border-transparent'
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  Reglas P1–P4
                </button>
              </div>
            </div>

            {isVpdSmart ? (
              <div className="space-y-4">
                {/* 1. RESUMEN OBJETIVO VPD EN VIVO */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="bg-neutral-950/80 border border-emerald-900/40 rounded-xl p-3.5">
                    <div className="text-[11px] text-neutral-400 flex items-center justify-between">
                      <span>Objetivo Consigna ({isLightOn ? '☀️ Día' : '🌙 Noche'})</span>
                      <span className="text-emerald-400 font-semibold">{activeProfile.name}</span>
                    </div>
                    <div className="text-xl font-bold text-emerald-300 font-mono mt-1">
                      {vMinTarget} – {vMaxTarget} <span className="text-xs font-normal text-neutral-400">kPa VPD</span>
                    </div>
                    <div className="text-[11px] text-neutral-500 mt-1">
                      Límites seguridad: {tMinTarget}–{tMaxTarget}°C • HR ≤ {hMaxTarget}%
                    </div>
                  </div>

                  <div className="bg-neutral-950/80 border border-neutral-800 rounded-xl p-3.5">
                    <div className="text-[11px] text-neutral-400 flex items-center justify-between">
                      <span>Lectura Shelly H&amp;T</span>
                      {liveVpd !== null && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            liveVpd > vMaxTarget
                              ? 'bg-cyan-950 text-cyan-300 border border-cyan-700/50'
                              : liveVpd < vMinTarget
                              ? 'bg-blue-950 text-blue-300 border border-blue-700/50'
                              : 'bg-emerald-950 text-emerald-300 border border-emerald-700/50'
                          }`}
                        >
                          {liveVpd > vMaxTarget ? 'VPD Alto' : liveVpd < vMinTarget ? 'VPD Bajo' : 'VPD Óptimo'}
                        </span>
                      )}
                    </div>
                    <div className="text-xl font-bold text-white font-mono mt-1">
                      {liveVpd !== null ? `${liveVpd.toFixed(2)} kPa` : '--'}
                    </div>
                    <div className="text-[11px] text-neutral-400 mt-1 font-mono">
                      {liveTemp !== null ? `${liveTemp.toFixed(1)}°C` : '--'} • {liveRh !== null ? `${liveRh.toFixed(0)}% HR` : '--'}
                    </div>
                  </div>

                  <div className="bg-neutral-950/80 border border-neutral-800 rounded-xl p-3.5 text-[11px] space-y-1">
                    <div className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">
                      Acción automática según VPD
                    </div>
                    <div className="text-cyan-300 flex items-center justify-between">
                      <span>↗ VPD Alto (&gt; {vMaxTarget}):</span>
                      <span className="font-semibold">
                        {vpdCfg.allowCool ? `Enfriar (si T° > ${(tMinTarget + 0.5).toFixed(1)}°)` : 'Frío off'}
                      </span>
                    </div>
                    <div className="text-blue-300 flex items-center justify-between">
                      <span>↘ VPD Bajo (&lt; {vMinTarget}):</span>
                      <span className="font-semibold">
                        {vpdCfg.allowDry && vpdCfg.allowHeat
                          ? 'Deshum / Calor'
                          : vpdCfg.allowDry
                          ? 'Deshumidificar'
                          : vpdCfg.allowHeat
                          ? 'Calefaccionar'
                          : 'Sin acción'}
                      </span>
                    </div>
                    <div className="text-emerald-300 flex items-center justify-between">
                      <span>✓ VPD Óptimo:</span>
                      <span className="font-semibold">
                        {vpdCfg.idleAction === 'fan_low' ? 'Brisa Suave (Low)' : 'Aire en Reposo'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. 4 INTERRUPTORES INTUITIVOS DE CAPACIDADES */}
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-neutral-400 mb-2">
                    Funciones permitidas al Aire Portátil (clic para activar/pausar)
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {(
                      [
                        {
                          key: 'allowCool' as const,
                          enabled: vpdCfg.allowCool,
                          icon: Snowflake,
                          title: 'Enfriar si el VPD sube',
                          desc: `Baja temperatura y VPD (solo si T° > ${(tMinTarget + 0.5).toFixed(1)}°C para no resecar de más).`,
                          activeCard: 'border-cyan-600/60 bg-cyan-950/20',
                          iconColor: 'text-cyan-400',
                        },
                        {
                          key: 'allowDry' as const,
                          enabled: vpdCfg.allowDry,
                          icon: Droplets,
                          title: 'Deshumidificar si el VPD baja',
                          desc: `Extrae humedad para subir el VPD o cuando la HR supera ${hMaxTarget}%.`,
                          activeCard: 'border-blue-600/60 bg-blue-950/20',
                          iconColor: 'text-blue-400',
                        },
                        {
                          key: 'allowHeat' as const,
                          enabled: vpdCfg.allowHeat,
                          icon: Flame,
                          title: 'Calefaccionar si hace frío',
                          desc: `Evita VPD bajo y frío nocturno cuando T° cae bajo ${tMinTarget}°C.`,
                          activeCard: 'border-orange-600/60 bg-orange-950/20',
                          iconColor: 'text-orange-400',
                        },
                        {
                          key: 'autoFanSpeed' as const,
                          enabled: vpdCfg.autoFanSpeed,
                          icon: Wind,
                          title: 'Turbina automática por desvío',
                          desc: 'Escala entre Baja / Media / Alta según qué tan lejos esté el VPD.',
                          activeCard: 'border-emerald-600/60 bg-emerald-950/20',
                          iconColor: 'text-emerald-400',
                        },
                      ] as const
                    ).map(item => {
                      const ItemIcon = item.icon;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={savingControl}
                          onClick={() =>
                            updateVpdConfigField(
                              { [item.key]: !item.enabled },
                              `${item.title}: ${!item.enabled ? 'ACTIVADO' : 'pausado'}.`
                            )
                          }
                          className={`text-left rounded-xl border p-3.5 transition-all flex items-start justify-between gap-3 ${
                            item.enabled
                              ? item.activeCard
                              : 'border-neutral-800 bg-neutral-950/60 opacity-65 hover:opacity-90'
                          }`}
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-lg bg-neutral-900 border border-neutral-800 flex items-center justify-center shrink-0 mt-0.5">
                              <ItemIcon className={`w-4 h-4 ${item.enabled ? item.iconColor : 'text-neutral-500'}`} />
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-white">{item.title}</div>
                              <p className="text-[11px] text-neutral-400 mt-0.5 leading-snug">{item.desc}</p>
                            </div>
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border shrink-0 ${
                              item.enabled
                                ? 'bg-emerald-950/80 border-emerald-600/60 text-emerald-300'
                                : 'bg-neutral-900 border-neutral-700 text-neutral-400'
                            }`}
                          >
                            {item.enabled ? 'ACTIVO' : 'PAUSADO'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3. CONFORT Y COMPORTAMIENTO EN RANGO (1 CLIC) */}
                <div className="bg-neutral-950/70 border border-neutral-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-neutral-400 font-semibold mr-1">
                      Al alcanzar VPD óptimo:
                    </span>
                    <button
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        updateVpdConfigField(
                          { idleAction: 'off' },
                          'Al estabilizar VPD, el aire se apagará.'
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all flex items-center gap-1.5 ${
                        vpdCfg.idleAction === 'off'
                          ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                          : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      Apagar aire
                    </button>
                    <button
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        updateVpdConfigField(
                          { idleAction: 'fan_low' },
                          'Al estabilizar VPD, quedará en Brisa Suave (Ventilador Bajo).'
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all flex items-center gap-1.5 ${
                        vpdCfg.idleAction === 'fan_low'
                          ? 'bg-cyan-600/25 border-cyan-500 text-cyan-200'
                          : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Wind className="w-3.5 h-3.5" />
                      Brisa suave (Ventilador Bajo)
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        updateVpdConfigField(
                          { swingHorizontal: !vpdCfg.swingHorizontal },
                          !vpdCfg.swingHorizontal ? 'Oscilación horizontal activada.' : 'Oscilación horizontal desactivada.'
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-all ${
                        vpdCfg.swingHorizontal
                          ? 'bg-cyan-600/25 border-cyan-500 text-cyan-200'
                          : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                      }`}
                    >
                      <MoveHorizontal className="w-3.5 h-3.5" />
                      Oscilación: <strong>{vpdCfg.swingHorizontal ? 'ON' : 'OFF'}</strong>
                    </button>

                    <button
                      type="button"
                      disabled={savingControl}
                      onClick={() =>
                        handleSetAutopilotControl(
                          { nightQuietMode: !autopilotControl.nightQuietMode },
                          !autopilotControl.nightQuietMode
                            ? 'Modo Nocturno Silencioso activado (Vel. Baja + Sleep ON de Noche).'
                            : 'Modo Nocturno Silencioso desactivado.'
                        )
                      }
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-all ${
                        autopilotControl.nightQuietMode
                          ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                          : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Moon className="w-3.5 h-3.5" />
                      Nocturno Silencioso: <strong>{autopilotControl.nightQuietMode ? 'ON' : 'OFF'}</strong>
                    </button>
                  </div>
                </div>

                {/* 4. AJUSTES FINOS & PROTECCIONES (COLAPSABLE) */}
                <div className="border border-neutral-800 rounded-xl bg-neutral-950/50 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowVpdAdvanced(prev => !prev)}
                    className="w-full px-4 py-2.5 flex items-center justify-between text-xs text-neutral-300 hover:text-white hover:bg-neutral-900/50 transition-colors"
                  >
                    <span className="flex items-center gap-2 font-semibold">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-neutral-400" />
                      Ajustes Finos &amp; Protecciones
                      <span className="text-[11px] font-normal text-neutral-500 hidden sm:inline">
                        (Histéresis ±{vpdCfg.hysteresisKpa} kPa • Compresor {vpdCfg.cooldownMinutes}m • Override{' '}
                        {autopilotControl.manualOverrideMinutes}m • Watchdog {autopilotControl.staleSensorTimeoutMin}m)
                      </span>
                    </span>
                    {showVpdAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>

                  {showVpdAdvanced && (
                    <div className="p-4 pt-2 border-t border-neutral-800/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                      <div>
                        <label className="text-[11px] text-neutral-400 block mb-1">Histéresis VPD (± kPa)</label>
                        <select
                          value={vpdCfg.hysteresisKpa}
                          disabled={savingControl}
                          onChange={e =>
                            updateVpdConfigField(
                              { hysteresisKpa: parseFloat(e.target.value) },
                              'Banda anti-cortociclo VPD actualizada.'
                            )
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        >
                          <option value={0.03}>± 0.03 kPa (Preciso)</option>
                          <option value={0.05}>± 0.05 kPa (Rec.)</option>
                          <option value={0.08}>± 0.08 kPa (Suave)</option>
                          <option value={0.12}>± 0.12 kPa (Ahorro)</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] text-neutral-400 block mb-1">Protección compresor</label>
                        <select
                          value={vpdCfg.cooldownMinutes}
                          disabled={savingControl}
                          onChange={e =>
                            updateVpdConfigField(
                              { cooldownMinutes: parseInt(e.target.value, 10) },
                              'Cooldown del compresor actualizado.'
                            )
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        >
                          <option value={5}>Mínimo 5 min</option>
                          <option value={8}>Mínimo 8 min</option>
                          <option value={10}>Mínimo 10 min (Rec.)</option>
                          <option value={15}>Mínimo 15 min</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] text-neutral-400 block mb-1">Respeto a Control Manual</label>
                        <select
                          value={autopilotControl.manualOverrideMinutes}
                          disabled={savingControl}
                          onChange={e =>
                            handleSetAutopilotControl(
                              { manualOverrideMinutes: parseInt(e.target.value, 10) },
                              'Tiempo de respeto manual actualizado.'
                            )
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        >
                          <option value={0}>Desactivado</option>
                          <option value={15}>Pausar 15 min</option>
                          <option value={30}>Pausar 30 min (Rec.)</option>
                          <option value={60}>Pausar 60 min</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] text-neutral-400 block mb-1">Watchdog Shelly H&amp;T</label>
                        <select
                          value={autopilotControl.staleSensorTimeoutMin}
                          disabled={savingControl}
                          onChange={e =>
                            handleSetAutopilotControl(
                              { staleSensorTimeoutMin: parseInt(e.target.value, 10) },
                              'Watchdog anti-congelamiento actualizado.'
                            )
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                        >
                          <option value={0}>Desactivado</option>
                          <option value={30}>Apagar tras 30 min sin señal</option>
                          <option value={40}>Apagar tras 40 min (Rec.)</option>
                          <option value={60}>Apagar tras 60 min sin señal</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {(
                [
                  {
                    key: 'cool' as AutopilotSlotKey,
                    prio: 'P1',
                    title: 'Modo Frío (Sobre Máx. Consigna)',
                    icon: Snowflake,
                    borderClass: 'border-cyan-900/50',
                    accentText: 'text-cyan-300',
                    dayLine: `☀️ Día: Temp > ${activeProfile.day_temp_max}°C`,
                    nightLine: `🌙 Noche: Temp > ${activeProfile.night_temp_max}°C`,
                  },
                  {
                    key: 'heat' as AutopilotSlotKey,
                    prio: 'P2',
                    title: 'Modo Calor (Bajo Mín. Consigna)',
                    icon: Flame,
                    borderClass: 'border-orange-900/50',
                    accentText: 'text-orange-300',
                    dayLine: `☀️ Día: Temp < ${activeProfile.day_temp_min}°C`,
                    nightLine: `🌙 Noche: Temp < ${activeProfile.night_temp_min}°C`,
                  },
                  {
                    key: 'dry' as AutopilotSlotKey,
                    prio: 'P3',
                    title: 'Modo Deshumidificar (Hum Alta sin Frío)',
                    icon: Droplets,
                    borderClass: 'border-blue-900/50',
                    accentText: 'text-blue-300',
                    dayLine: `☀️ Día: Hum > ${activeProfile.day_humidity_max}% y T >= ${activeProfile.day_temp_min}°C`,
                    nightLine: `🌙 Noche: Hum > ${activeProfile.night_humidity_max}% y T >= ${activeProfile.night_temp_min}°C`,
                  },
                  {
                    key: 'off' as AutopilotSlotKey,
                    prio: 'P4',
                    title: 'Apagar Aire (Al Volver a Rango Consigna)',
                    icon: Power,
                    borderClass: 'border-red-900/40',
                    accentText: 'text-red-300',
                    dayLine: `☀️ Día: ${dayOff.tLow}–${dayOff.tHigh}°C${autopilotState.slots.dry.enabled ? ` y Hum <= ${dayOff.hHigh}%` : ''}`,
                    nightLine: `🌙 Noche: ${nightOff.tLow}–${nightOff.tHigh}°C${autopilotState.slots.dry.enabled ? ` y Hum <= ${nightOff.hHigh}%` : ''}`,
                  },
                ] as const
              ).map(card => {
                const Icon = card.icon;
                const cfg = autopilotState.slots[card.key];
                const isTempMode = card.key === 'cool' || card.key === 'heat';
                const isExpanded = expandedSlots[card.key];

                return (
                  <div
                    key={card.key}
                    className={`bg-neutral-950/75 border ${card.borderClass} rounded-xl p-4 space-y-3 transition-all ${
                      !cfg.enabled ? 'opacity-65' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-xs font-mono font-bold text-white">
                            {card.prio}
                          </span>
                          <Icon className={`w-4 h-4 shrink-0 ${card.accentText}`} />
                          <h4 className="font-bold text-sm text-white truncate">{card.title}</h4>
                        </div>
                        <div className="text-[11px] font-mono mt-1.5 space-y-0.5">
                          <div className={isLightOn ? 'text-amber-300 font-semibold' : 'text-neutral-500'}>
                            {card.dayLine} {isLightOn && <span className="text-[10px] ml-1">(Vigente)</span>}
                          </div>
                          <div className={!isLightOn ? 'text-indigo-300 font-semibold' : 'text-neutral-500'}>
                            {card.nightLine} {!isLightOn && <span className="text-[10px] ml-1">(Vigente)</span>}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggleAutopilotSlot(card.key)}
                        disabled={togglingSlot === card.key}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold border shrink-0 transition-colors inline-flex items-center gap-1.5 disabled:opacity-60 ${
                          cfg.enabled
                            ? 'bg-emerald-950/70 border-emerald-600/60 text-emerald-300 hover:bg-emerald-900/60'
                            : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                        }`}
                        title="Activar o pausar inmediatamente en el servidor"
                      >
                        {togglingSlot === card.key && <Loader2 className="w-3 h-3 animate-spin" />}
                        {cfg.enabled ? 'ACTIVO' : 'PAUSADO'}
                      </button>
                    </div>

                    {/* RESUMEN COMPACTO EN 1 LÍNEA + BOTÓN DESPLEGAR AJUSTES */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-neutral-800/80">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {card.key !== 'off' ? (
                          <>
                            <span className="px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
                              {cfg.photoperiod === 'both' ? 'Día y Noche' : cfg.photoperiod === 'day' ? '☀️ Solo Día' : '🌙 Solo Noche'}
                            </span>
                            {isTempMode && (
                              <span className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/40 text-emerald-300">
                                {cfg.thermostatMode === 'shelly_master'
                                  ? `🎯 Maestro Shelly (${card.key === 'cool' ? '16°C' : '31°C'})`
                                  : `🌡️ Interno ${cfg.temp_set}°C`}
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
                              Turbina: {fanLabelMap[cfg.windspeed] || cfg.windspeed}
                            </span>
                            {cfg.windshakeH !== 'keep' && (
                              <span className="px-2 py-0.5 rounded bg-blue-950/40 border border-blue-800/40 text-blue-300">
                                Osc: {cfg.windshakeH === 'on' ? 'ON' : 'OFF'}
                              </span>
                            )}
                            {cfg.Sleeping_mode !== 'keep' && (
                              <span className="px-2 py-0.5 rounded bg-indigo-950/40 border border-indigo-800/40 text-indigo-300">
                                Sleep: {cfg.Sleeping_mode === 'on' ? 'ON' : 'OFF'}
                              </span>
                            )}
                            {cfg.timerMinutes > 0 && (
                              <span className="px-2 py-0.5 rounded bg-amber-950/40 border border-amber-800/40 text-amber-300">
                                Timer Off: {cfg.timerMinutes}m
                              </span>
                            )}
                            {autopilotControl.nightQuietMode && !isLightOn && (
                              <span className="px-2 py-0.5 rounded bg-indigo-950/60 border border-indigo-700/50 text-indigo-200">
                                🌙 Silencioso activo
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
                              Corte inteligente según modo activo
                            </span>
                            {cfg.timerMinutes > 0 && (
                              <span className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/40 text-emerald-300">
                                Re-encender: {cfg.timerMinutes}m
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSlots(prev => ({ ...prev, [card.key]: !prev[card.key] }))
                        }
                        className="text-[11px] px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 flex items-center gap-1 shrink-0"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        {isExpanded ? 'Ocultar' : 'Ajustar Tuya'}
                        {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>
                    </div>

                    {/* AJUSTES DETALLADOS DESPLEGABLES */}
                    {isExpanded && (
                      card.key !== 'off' ? (
                        <div className="space-y-2.5 pt-2 border-t border-neutral-800/80 text-xs">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="text-[11px] text-neutral-400 block mb-1">Fotoperiodo</label>
                              <select
                                value={cfg.photoperiod}
                                onChange={e => updateAutopilotSlot(card.key, { photoperiod: e.target.value as any })}
                                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                              >
                                <option value="both">Día y Noche</option>
                                <option value="day">☀️ Solo Día</option>
                                <option value="night">🌙 Solo Noche</option>
                              </select>
                            </div>

                            <div>
                              <label className="text-[11px] text-neutral-400 block mb-1">Velocidad Turbina</label>
                              <select
                                value={cfg.windspeed}
                                onChange={e => updateAutopilotSlot(card.key, { windspeed: e.target.value as any })}
                                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                              >
                                <option value="low">Baja</option>
                                <option value="med">Media</option>
                                <option value="high">Alta</option>
                                <option value="keep">Sin cambio</option>
                              </select>
                            </div>
                          </div>

                          {isTempMode && (
                            <div className="bg-neutral-900/70 border border-neutral-800 rounded-lg p-2.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] text-neutral-400 flex items-center gap-1">
                                  <Target className="w-3 h-3 text-emerald-400" />
                                  Control de Corte (°C):
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => updateAutopilotSlot(card.key, { thermostatMode: 'shelly_master' })}
                                    className={`px-2 py-1 rounded text-[11px] font-semibold border ${
                                      cfg.thermostatMode === 'shelly_master'
                                        ? 'bg-emerald-950/70 border-emerald-500 text-emerald-200'
                                        : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                                    }`}
                                  >
                                    Maestro Shelly H&amp;T ({card.key === 'cool' ? '16°C' : '31°C'})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateAutopilotSlot(card.key, {
                                        thermostatMode: 'ac_internal',
                                        temp_set: cfg.temp_set === 16 || cfg.temp_set === 31 ? (card.key === 'cool' ? 23 : 21) : cfg.temp_set,
                                      })
                                    }
                                    className={`px-2 py-1 rounded text-[11px] font-semibold border ${
                                      cfg.thermostatMode === 'ac_internal'
                                        ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                                        : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                                    }`}
                                  >
                                    Interno AC
                                  </button>
                                  {cfg.thermostatMode === 'ac_internal' && (
                                    <input
                                      type="number"
                                      min={16}
                                      max={31}
                                      value={cfg.temp_set}
                                      onChange={e =>
                                        updateAutopilotSlot(card.key, {
                                          temp_set: Math.min(31, Math.max(16, parseInt(e.target.value || '23', 10) || 23)),
                                        })
                                      }
                                      className="w-14 bg-neutral-950 border border-cyan-700 rounded px-2 py-0.5 text-white text-xs font-mono text-center"
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="text-[11px] text-neutral-400 block mb-1">Oscilación</label>
                              <select
                                value={cfg.windshakeH}
                                onChange={e => updateAutopilotSlot(card.key, { windshakeH: e.target.value as TriStateToggle })}
                                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white text-xs"
                              >
                                <option value="keep">No tocar</option>
                                <option value="on">Activar</option>
                                <option value="off">Apagar</option>
                              </select>
                            </div>

                            <div>
                              <label className="text-[11px] text-neutral-400 block mb-1">Modo Sleep</label>
                              <select
                                value={cfg.Sleeping_mode}
                                onChange={e => updateAutopilotSlot(card.key, { Sleeping_mode: e.target.value as TriStateToggle })}
                                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white text-xs"
                              >
                                <option value="keep">No tocar</option>
                                <option value="on">Activar</option>
                                <option value="off">Apagar</option>
                              </select>
                            </div>

                            <div>
                              <label className="text-[11px] text-neutral-400 block mb-1">Timer Off (min)</label>
                              <input
                                type="number"
                                min={0}
                                max={1440}
                                value={cfg.timerMinutes}
                                onChange={e =>
                                  updateAutopilotSlot(card.key, {
                                    timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                                  })
                                }
                                placeholder="0 = Sin timer"
                                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white text-xs font-mono"
                              />
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="pt-2 border-t border-neutral-800/80 text-xs space-y-2">
                          <p className="text-neutral-400">
                            Apaga el Aire Portátil cuando el <strong className="text-emerald-300">Shelly H&amp;T</strong> confirma que volvió al rango objetivo (con corte de seguridad automático si se pasa del extremo opuesto).
                          </p>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-neutral-400">Timer Auto-Reencendido (opcional, min):</span>
                            <input
                              type="number"
                              min={0}
                              max={1440}
                              value={cfg.timerMinutes}
                              onChange={e =>
                                updateAutopilotSlot('off', {
                                  timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                                })
                              }
                              className="w-24 bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1 text-white text-xs font-mono"
                            />
                          </div>
                        </div>
                      )
                    )}
                  </div>
                );
              })}
            </div>

            {/* BARRA DE PROTECCIONES, MODO NOCTURNO Y AUTO-GUARDADO */}
            <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Histéresis retorno (°C)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    max={5}
                    value={autopilotState.hysteresis}
                    onChange={e => {
                      hasUnsavedAutopilotEdits.current = true;
                      setAutopilotDirty(true);
                      setAutopilotState(prev => ({ ...prev, hysteresis: parseFloat(e.target.value) || 0 }));
                      scheduleAutopilotAutoSave();
                    }}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Protección compresor (min)</label>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={autopilotState.cooldown_minutes}
                    onChange={e => {
                      hasUnsavedAutopilotEdits.current = true;
                      setAutopilotDirty(true);
                      setAutopilotState(prev => ({
                        ...prev,
                        cooldown_minutes: Math.max(1, parseInt(e.target.value || '10', 10) || 10),
                      }));
                      scheduleAutopilotAutoSave();
                    }}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Respeto a Control Manual</label>
                  <select
                    value={autopilotControl.manualOverrideMinutes}
                    disabled={savingControl}
                    onChange={e =>
                      handleSetAutopilotControl(
                        { manualOverrideMinutes: parseInt(e.target.value, 10) },
                        'Tiempo de respeto manual actualizado.'
                      )
                    }
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                  >
                    <option value={0}>Desactivado</option>
                    <option value={15}>Pausar 15 min</option>
                    <option value={30}>Pausar 30 min (Rec.)</option>
                    <option value={60}>Pausar 60 min</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Watchdog Shelly H&amp;T</label>
                  <select
                    value={autopilotControl.staleSensorTimeoutMin}
                    disabled={savingControl}
                    onChange={e =>
                      handleSetAutopilotControl(
                        { staleSensorTimeoutMin: parseInt(e.target.value, 10) },
                        'Watchdog anti-congelamiento actualizado.'
                      )
                    }
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-white text-xs"
                  >
                    <option value={0}>Desactivado</option>
                    <option value={30}>Apagar tras 30 min sin señal</option>
                    <option value={40}>Apagar tras 40 min (Rec.)</option>
                    <option value={60}>Apagar tras 60 min sin señal</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-neutral-800/80">
                <button
                  type="button"
                  disabled={savingControl}
                  onClick={() =>
                    handleSetAutopilotControl(
                      { nightQuietMode: !autopilotControl.nightQuietMode },
                      !autopilotControl.nightQuietMode
                        ? 'Modo Nocturno Silencioso activado (Vel. Baja + Sleep ON de Noche).'
                        : 'Modo Nocturno Silencioso desactivado.'
                    )
                  }
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold border flex items-center gap-2 transition-all self-start ${
                    autopilotControl.nightQuietMode
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                      : 'bg-neutral-900 border-neutral-700 text-neutral-400 hover:text-white'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  Modo Nocturno Silencioso (Vel. Baja + Sleep ON de Noche):{' '}
                  <strong>{autopilotControl.nightQuietMode ? 'ACTIVADO' : 'Desactivado'}</strong>
                </button>

                <div className="flex flex-wrap items-center gap-3">
                  {autopilotDirty && autoSaveStatus === 'idle' && (
                    <span className="text-xs px-2.5 py-1 rounded-full bg-amber-950/60 border border-amber-600/50 text-amber-300 font-medium">
                      Cambios pendientes
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={handleSyncAutopilot}
                    disabled={savingAutopilot}
                    className="px-5 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-lg flex items-center justify-center gap-2"
                  >
                    {savingAutopilot ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    {savingAutopilot ? 'Sincronizando...' : 'Guardar Piloto Automático'}
                  </button>
                </div>
              </div>
            </div>
              </>
            )}
          </div>
        );
      })()}

      {/* REGLAS AVANZADAS & OTROS EQUIPOS (COLAPSABLE POR DEFECTO SI NO HAY ACTIVAS) */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-400" />
              Reglas Avanzadas &amp; Otros Equipos ({advancedRules.length})
              <span className="text-xs font-normal text-neutral-400">
                ({advancedRules.filter(r => r.is_active).length} activas)
              </span>
            </h3>
            <p className="text-xs text-neutral-400 mt-0.5">
              Reglas adicionales por VPD, horarios o equipos Broadlink IR heredados.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setShowAdvancedRules(prev => !prev)}
              className="px-3 py-2 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-200 rounded-lg text-xs font-medium flex items-center gap-1.5"
            >
              {showAdvancedRules ? 'Ocultar' : 'Mostrar'}
              {showAdvancedRules ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={openNewRuleModal}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-medium transition-all shadow-md flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Nueva Regla Avanzada
            </button>
          </div>
        </div>

        {showAdvancedRules && (
          <div className="mt-5 pt-5 border-t border-neutral-800">
            {advancedRules.length === 0 ? (
              <div className="p-6 border border-dashed border-neutral-800 rounded-xl text-center text-neutral-500 text-sm">
                No hay reglas personalizadas adicionales fuera del Piloto Automático 4-en-1.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {advancedRules.map(rule => {
              const matchedCmd =
                commands.find(c => c.id === rule.command_id) || rule.broadlink_commands;
              const cmdMeta = matchedCmd ? parseCommandMeta(matchedCmd) : null;
              const equipName = cmdMeta?.equipment || 'Climatizador';
              const effAction =
                rule.action_type === 'deactivate'
                  ? 'deactivate'
                  : rule.action_type === 'activate'
                  ? 'activate'
                  : cmdMeta?.powerEffect === 'off'
                  ? 'deactivate'
                  : 'activate';

              const primaryDesc = describeCondition(
                rule.target_parameter,
                rule.condition,
                rule.threshold_source || 'manual',
                rule.threshold_value,
                rule.hysteresis,
                activeProfile
              );

              const secondaryDesc = rule.secondary_parameter
                ? describeCondition(
                    rule.secondary_parameter,
                    rule.secondary_condition || 'gte',
                    rule.secondary_threshold_source || 'profile_min',
                    rule.secondary_threshold_value,
                    0,
                    activeProfile
                  )
                : null;

              const isLinkedToProfile =
                (rule.threshold_source && rule.threshold_source !== 'manual') ||
                (rule.secondary_parameter && rule.secondary_threshold_source && rule.secondary_threshold_source !== 'manual');

              return (
                <div
                  key={rule.id}
                  className={`p-4 rounded-xl border transition-all flex flex-col justify-between ${
                    rule.is_active
                      ? 'bg-neutral-950/80 border-neutral-800'
                      : 'bg-neutral-950/40 border-neutral-900 opacity-60'
                  }`}
                >
                  <div>
                    <div className="flex justify-between items-start gap-2 mb-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                          <span className="px-2 py-0.5 rounded bg-blue-950/80 border border-blue-700/50 text-blue-300 text-[11px] font-bold font-mono">
                            P{rule.priority ?? 10}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-neutral-300 text-[11px] font-medium inline-flex items-center gap-1">
                            <Cpu className="w-3 h-3 text-blue-400" />
                            {equipName}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                              effAction === 'deactivate'
                                ? 'bg-red-950/50 text-red-300 border-red-800/50'
                                : 'bg-emerald-950/50 text-emerald-300 border-emerald-800/50'
                            }`}
                          >
                            {effAction === 'deactivate' ? '🔴 Apaga Equipo' : '🟢 Activa / Modo'}
                          </span>
                          {isLinkedToProfile && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-950/40 text-emerald-400 border border-emerald-800/40 text-[10px] inline-flex items-center gap-1">
                              <Link2 className="w-2.5 h-2.5" /> Consigna
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              rule.is_active
                                ? 'bg-emerald-400 shadow-sm shadow-emerald-400'
                                : 'bg-neutral-600'
                            }`}
                          />
                          <h4 className="font-bold text-white text-base truncate">{rule.name}</h4>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => handleToggleRule(rule.id, rule.is_active)}
                          className={`text-xs px-2.5 py-1 rounded font-medium ${
                            rule.is_active
                              ? 'bg-emerald-900/40 text-emerald-300 border border-emerald-700/50'
                              : 'bg-neutral-800 text-neutral-400'
                          }`}
                        >
                          {rule.is_active ? 'ACTIVA' : 'PAUSADA'}
                        </button>
                        <button
                          onClick={() => openEditRuleModal(rule)}
                          className="text-neutral-400 hover:text-blue-400 transition-colors p-1.5"
                          title="Editar regla / Vincular a Consignas"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteRule(rule.id)}
                          className="text-neutral-500 hover:text-red-400 transition-colors p-1.5"
                          title="Eliminar regla"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2 text-xs text-neutral-300 my-3 bg-neutral-900/60 p-3 rounded-lg border border-neutral-800/50">
                      <div>
                        <div className="flex justify-between items-start gap-2">
                          <span className="text-neutral-500 shrink-0">Condición 1:</span>
                          <span className="font-mono font-medium text-amber-300 text-right">
                            {primaryDesc.title}
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-400 text-right mt-0.5">
                          {primaryDesc.resolvedPreview}
                        </div>
                      </div>

                      {secondaryDesc && (
                        <div className="pt-1.5 border-t border-neutral-800/70">
                          <div className="flex justify-between items-start gap-2">
                            <span className="text-blue-400 font-semibold shrink-0">Y (AND):</span>
                            <span className="font-mono font-medium text-blue-300 text-right">
                              {secondaryDesc.title}
                            </span>
                          </div>
                          <div className="text-[11px] text-neutral-400 text-right mt-0.5">
                            {secondaryDesc.resolvedPreview}
                          </div>
                        </div>
                      )}

                      <div className="flex justify-between pt-1.5 border-t border-neutral-800/70">
                        <span className="text-neutral-500">Fotoperiodo:</span>
                        <span className="capitalize">
                          {rule.mode === 'both'
                            ? 'Día y Noche'
                            : rule.mode === 'day'
                            ? '☀️ Solo Día'
                            : '🌙 Solo Noche'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-neutral-500">Acción a Disparar:</span>
                        <span className="text-emerald-400 font-semibold truncate ml-2 flex items-center gap-1.5">
                          {rule.broadlink_commands?.hex_code?.startsWith('TUYA:') && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-950/70 text-cyan-300 border border-cyan-700/50 font-bold">
                              Wi-Fi
                            </span>
                          )}
                          {rule.broadlink_commands?.name || 'Comando no asignado'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-neutral-500">Protección Compresor:</span>
                        <span>
                          Cooldown {rule.cooldown_minutes} min (Histéresis: {rule.hysteresis})
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] text-neutral-500 flex items-center gap-1.5 mt-1">
                    <Clock className="w-3.5 h-3.5" />
                    Último disparo:{' '}
                    {rule.last_triggered_at
                      ? new Date(rule.last_triggered_at).toLocaleTimeString('es-AR')
                      : 'Nunca'}
                  </div>
                </div>
              );
            })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* HISTORIAL RECIENTE DE ACCIONES */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl">
        <h3 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
          <Clock className="w-5 h-5 text-neutral-400" />
          Registro Histórico de Disparos Automáticos
        </h3>
        {logs.length === 0 ? (
          <p className="text-sm text-neutral-500">No hay registros de disparos recientes.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-neutral-300">
              <thead className="bg-neutral-950 text-neutral-500 uppercase tracking-wider border-b border-neutral-800">
                <tr>
                  <th className="py-2.5 px-4">Hora</th>
                  <th className="py-2.5 px-4">Modo</th>
                  <th className="py-2.5 px-4">Evento / Causa</th>
                  <th className="py-2.5 px-4">Valor Medido</th>
                  <th className="py-2.5 px-4">Comando Emitido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800">
                {logs.map(log => (
                  <tr key={log.id} className="hover:bg-neutral-800/30">
                    <td className="py-2 px-4 font-mono">
                      {new Date(log.created_at).toLocaleTimeString('es-AR')}
                    </td>
                    <td className="py-2 px-4">
                      {log.mode === 'day' ? (
                        <span className="text-amber-400 font-semibold">☀️ DÍA</span>
                      ) : (
                        <span className="text-indigo-400 font-semibold">🌙 NOCHE</span>
                      )}
                    </td>
                    <td className="py-2 px-4">{log.event_description}</td>
                    <td className="py-2 px-4 font-mono font-medium text-emerald-400">
                      {log.triggered_value}
                    </td>
                    <td className="py-2 px-4 font-semibold text-white">{log.command_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL NUEVO PERFIL DE CONSIGNAS */}
      {isNewProfileOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-xl max-w-xl w-full p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-white flex items-center gap-2">
                <Sliders className="w-5 h-5 text-emerald-400" />
                Nuevo Perfil de Consignas Ambientales
              </h3>
              <button
                onClick={() => setIsNewProfileOpen(false)}
                className="text-neutral-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mb-4">
              <label className="text-xs text-neutral-400 block mb-2">
                Plantillas Agronómicas Rápidas (1 clic):
              </label>
              <div className="grid grid-cols-2 gap-2">
                {PROFILE_PRESETS.map(preset => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setNewProfileForm({ ...preset, name: preset.label })}
                    className="text-left px-3 py-2 rounded-lg bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200 transition-colors"
                  >
                    <div className="font-semibold text-emerald-400">{preset.label}</div>
                    <div className="text-[10px] text-neutral-400 mt-0.5">
                      ☀️ {preset.day_temp_min}–{preset.day_temp_max}°C / {preset.day_humidity_min}–{preset.day_humidity_max}% • VPD {preset.day_vpd_min}–{preset.day_vpd_max}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Nombre del Perfil</label>
                <input
                  type="text"
                  value={newProfileForm.name}
                  onChange={e => updateNewProfileField({ name: e.target.value })}
                  className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                  placeholder="Ej. Floración Carpa 2"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-950/25 border border-emerald-800/40 rounded-lg px-3 py-2 text-xs">
                <label className="flex items-center gap-2 cursor-pointer text-emerald-200 font-medium">
                  <input
                    type="checkbox"
                    checked={autoCalcNewProfileVpd}
                    onChange={e => {
                      const next = e.target.checked;
                      setAutoCalcNewProfileVpd(next);
                      if (next) {
                        setNewProfileForm(prev => applyVpdAutoCalc(prev));
                      }
                    }}
                    className="rounded border-neutral-700 bg-neutral-900 text-emerald-500"
                  />
                  Auto-calcular VPD Foliar desde Temp y Humedad (Hoja -1.5°C)
                </label>
                <button
                  type="button"
                  onClick={() => setNewProfileForm(prev => applyVpdAutoCalc(prev))}
                  className="px-2.5 py-1 rounded bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-500/50 text-emerald-200 text-[11px] font-semibold"
                >
                  Recalcular VPD ahora
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-neutral-950/60 p-4 rounded-xl border border-neutral-800">
                <div className="space-y-2.5">
                  <div className="text-xs font-bold text-amber-400 flex items-center gap-1.5 border-b border-neutral-800 pb-1.5">
                    <Sun className="w-4 h-4" /> DÍA (Luces ON)
                  </div>
                  <div>
                    <label className="text-[11px] text-neutral-400 block mb-1">Temperatura (°C) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="0.5"
                        value={newProfileForm.day_temp_min}
                        onChange={e => updateNewProfileField({ day_temp_min: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="0.5"
                        value={newProfileForm.day_temp_max}
                        onChange={e => updateNewProfileField({ day_temp_max: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] text-neutral-400 block mb-1">Humedad (%) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="1"
                        value={newProfileForm.day_humidity_min}
                        onChange={e => updateNewProfileField({ day_humidity_min: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="1"
                        value={newProfileForm.day_humidity_max}
                        onChange={e => updateNewProfileField({ day_humidity_max: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] text-emerald-400 block mb-1">VPD Foliar (kPa) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="0.05"
                        value={newProfileForm.day_vpd_min}
                        onChange={e => {
                          setAutoCalcNewProfileVpd(false);
                          updateNewProfileField({ day_vpd_min: parseFloat(e.target.value) });
                        }}
                        className="bg-neutral-900 border border-emerald-800/60 rounded px-2 py-1 text-emerald-200 text-xs font-mono"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="0.05"
                        value={newProfileForm.day_vpd_max}
                        onChange={e => {
                          setAutoCalcNewProfileVpd(false);
                          updateNewProfileField({ day_vpd_max: parseFloat(e.target.value) });
                        }}
                        className="bg-neutral-900 border border-emerald-800/60 rounded px-2 py-1 text-emerald-200 text-xs font-mono"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="text-xs font-bold text-indigo-400 flex items-center gap-1.5 border-b border-neutral-800 pb-1.5">
                    <Moon className="w-4 h-4" /> NOCHE (Luces OFF)
                  </div>
                  <div>
                    <label className="text-[11px] text-neutral-400 block mb-1">Temperatura (°C) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="0.5"
                        value={newProfileForm.night_temp_min}
                        onChange={e => updateNewProfileField({ night_temp_min: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="0.5"
                        value={newProfileForm.night_temp_max}
                        onChange={e => updateNewProfileField({ night_temp_max: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] text-neutral-400 block mb-1">Humedad (%) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="1"
                        value={newProfileForm.night_humidity_min}
                        onChange={e => updateNewProfileField({ night_humidity_min: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="1"
                        value={newProfileForm.night_humidity_max}
                        onChange={e => updateNewProfileField({ night_humidity_max: parseFloat(e.target.value) }, true)}
                        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-white text-xs"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] text-emerald-400 block mb-1">VPD Foliar (kPa) — Mín / Máx</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="0.05"
                        value={newProfileForm.night_vpd_min}
                        onChange={e => {
                          setAutoCalcNewProfileVpd(false);
                          updateNewProfileField({ night_vpd_min: parseFloat(e.target.value) });
                        }}
                        className="bg-neutral-900 border border-emerald-800/60 rounded px-2 py-1 text-emerald-200 text-xs font-mono"
                        placeholder="Mín"
                      />
                      <input
                        type="number"
                        step="0.05"
                        value={newProfileForm.night_vpd_max}
                        onChange={e => {
                          setAutoCalcNewProfileVpd(false);
                          updateNewProfileField({ night_vpd_max: parseFloat(e.target.value) });
                        }}
                        className="bg-neutral-900 border border-emerald-800/60 rounded px-2 py-1 text-emerald-200 text-xs font-mono"
                        placeholder="Máx"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6 border-t border-neutral-800 pt-4">
              <button
                onClick={() => setIsNewProfileOpen(false)}
                className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 rounded-lg text-sm"
              >
                Cancelar
              </button>
              <button
                onClick={handleCreateProfile}
                disabled={saving}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-medium"
              >
                {saving ? 'Creando...' : 'Crear y Activar Perfil'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CREAR / EDITAR REGLA */}
      {isRuleModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-xl max-w-2xl w-full p-6 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-white">
                {ruleForm.id ? 'Editar Regla de Automatización' : 'Nueva Regla de Automatización Climática'}
              </h3>
              <button
                onClick={() => setIsRuleModalOpen(false)}
                className="text-neutral-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* PLANTILLAS RÁPIDAS 3-EN-1 */}
            <div className="mb-5 bg-neutral-950/70 border border-neutral-800 rounded-xl p-3">
              <div className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Plantillas Equipo 3-en-1 / Climatizador (vinculadas a Consignas por Prioridad):
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => applyRuleTemplate('cool')}
                  className="px-2.5 py-2 rounded-lg bg-sky-950/40 hover:bg-sky-950/70 border border-sky-800/50 text-sky-300 text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <Snowflake className="w-3.5 h-3.5 shrink-0" />
                  <span>P1 Frío</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyRuleTemplate('heat')}
                  className="px-2.5 py-2 rounded-lg bg-orange-950/40 hover:bg-orange-950/70 border border-orange-800/50 text-orange-300 text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <Flame className="w-3.5 h-3.5 shrink-0" />
                  <span>P2 Calor</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyRuleTemplate('dry')}
                  className="px-2.5 py-2 rounded-lg bg-blue-950/40 hover:bg-blue-950/70 border border-blue-800/50 text-blue-300 text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <Droplets className="w-3.5 h-3.5 shrink-0" />
                  <span>P3 Deshum</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyRuleTemplate('off')}
                  className="px-2.5 py-2 rounded-lg bg-red-950/40 hover:bg-red-950/70 border border-red-800/50 text-red-300 text-xs font-medium flex items-center gap-1.5 transition-colors"
                >
                  <Power className="w-3.5 h-3.5 shrink-0" />
                  <span>P4 Apagar</span>
                </button>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Nombre Descriptivo</label>
                <input
                  type="text"
                  placeholder="ej. Modo Frío sobre Máx Consigna"
                  value={ruleForm.name}
                  onChange={e => setRuleForm({ ...ruleForm, name: e.target.value })}
                  className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Fotoperiodo</label>
                  <select
                    value={ruleForm.mode}
                    onChange={e => setRuleForm({ ...ruleForm, mode: e.target.value })}
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                  >
                    <option value="both">Día y Noche (Auto Consigna)</option>
                    <option value="day">☀️ Solo Día (Luz ON)</option>
                    <option value="night">🌙 Solo Noche (Luz OFF)</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Prioridad (1 = Mayor)</label>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={ruleForm.priority}
                    onChange={e => setRuleForm({ ...ruleForm, priority: parseInt(e.target.value, 10) || 1 })}
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">Efecto sobre Equipo</label>
                  <select
                    value={ruleForm.action_type}
                    onChange={e => setRuleForm({ ...ruleForm, action_type: e.target.value })}
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                  >
                    <option value="activate">🟢 Encender / Cambiar Modo</option>
                    <option value="deactivate">🔴 Apagar Equipo</option>
                    <option value="auto">⚙️ Detectar según comando</option>
                  </select>
                </div>
              </div>

              {/* CONDICIÓN PRIMARIA */}
              <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-3">
                <div className="text-xs font-semibold text-amber-400 uppercase tracking-wider">
                  Condición Principal
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-neutral-400 block mb-1">Variable a Medir</label>
                    <select
                      value={ruleForm.target_parameter}
                      onChange={e => {
                        const nextParam = e.target.value;
                        setRuleForm(prev => ({
                          ...prev,
                          target_parameter: nextParam,
                          threshold_source:
                            nextParam === 'all_climate'
                              ? 'profile_in_range'
                              : prev.threshold_source,
                        }));
                      }}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                    >
                      <option value="temperature">Temperatura (°C)</option>
                      <option value="humidity">Humedad Relativa (%)</option>
                      <option value="vpd">VPD Foliar (kPa)</option>
                      <option value="all_climate">Clima Completo (Temp + Hum dentro de Consigna)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs text-neutral-400 block mb-1">Fuente del Umbral</label>
                    <select
                      value={ruleForm.threshold_source}
                      onChange={e => setRuleForm({ ...ruleForm, threshold_source: e.target.value })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                    >
                      {ruleForm.target_parameter !== 'all_climate' && (
                        <>
                          <option value="profile_max">🔗 Máxima de Consigna (Día/Noche)</option>
                          <option value="profile_min">🔗 Mínima de Consigna (Día/Noche)</option>
                        </>
                      )}
                      <option value="profile_in_range">🔗 Dentro de Consigna (con histéresis)</option>
                      {ruleForm.target_parameter !== 'all_climate' && (
                        <option value="manual">🔢 Número Fijo Manual</option>
                      )}
                    </select>
                  </div>
                </div>

                {ruleForm.threshold_source !== 'profile_in_range' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-neutral-400 block mb-1">Operador</label>
                      <select
                        value={ruleForm.condition}
                        onChange={e => setRuleForm({ ...ruleForm, condition: e.target.value })}
                        className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                      >
                        <option value="greater_than">Mayor que (&gt;)</option>
                        <option value="less_than">Menor que (&lt;)</option>
                        <option value="gte">Mayor o igual (&gt;=)</option>
                        <option value="lte">Menor o igual (&lt;=)</option>
                      </select>
                    </div>

                    {ruleForm.threshold_source === 'manual' && (
                      <div>
                        <label className="text-xs text-neutral-400 block mb-1">Valor Umbral Fijo</label>
                        <input
                          type="number"
                          step={ruleForm.target_parameter === 'vpd' ? '0.05' : '0.5'}
                          value={ruleForm.threshold_value}
                          onChange={e =>
                            setRuleForm({ ...ruleForm, threshold_value: parseFloat(e.target.value) })
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                        />
                      </div>
                    )}
                  </div>
                )}

                {ruleForm.threshold_source !== 'manual' && (
                  <div className="bg-emerald-950/30 border border-emerald-800/40 rounded-lg px-3 py-2 text-xs text-emerald-300 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5" />
                      Límites en vivo ({activeProfile?.name}):
                    </span>
                    <span className="font-mono">{primaryModalPreview.resolvedPreview}</span>
                  </div>
                )}
              </div>

              {/* 2ª CONDICIÓN COMBINADA (Y / AND) */}
              <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-3">
                <label className="flex items-center gap-2.5 cursor-pointer text-xs font-semibold text-blue-300">
                  <input
                    type="checkbox"
                    checked={ruleForm.hasSecondary}
                    onChange={e => setRuleForm({ ...ruleForm, hasSecondary: e.target.checked })}
                    className="rounded border-neutral-700 bg-neutral-900 text-blue-500"
                  />
                  Agregar 2ª Condición combinada (&quot;Y&quot; / AND) — Útil para Deshumidificar solo si no hace frío
                </label>

                {ruleForm.hasSecondary && (
                  <div className="space-y-3 pt-2 border-t border-neutral-800/80">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="text-xs text-neutral-400 block mb-1">2ª Variable</label>
                        <select
                          value={ruleForm.secondary_parameter}
                          onChange={e =>
                            setRuleForm({ ...ruleForm, secondary_parameter: e.target.value })
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-2 text-white text-xs"
                        >
                          <option value="temperature">Temperatura (°C)</option>
                          <option value="humidity">Humedad (%)</option>
                          <option value="vpd">VPD Foliar (kPa)</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-xs text-neutral-400 block mb-1">Condición</label>
                        <select
                          value={ruleForm.secondary_condition}
                          onChange={e =>
                            setRuleForm({ ...ruleForm, secondary_condition: e.target.value })
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-2 text-white text-xs"
                        >
                          <option value="gte">Mayor o igual (&gt;=)</option>
                          <option value="greater_than">Mayor que (&gt;)</option>
                          <option value="lte">Menor o igual (&lt;=)</option>
                          <option value="less_than">Menor que (&lt;)</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-xs text-neutral-400 block mb-1">Fuente Umbral 2</label>
                        <select
                          value={ruleForm.secondary_threshold_source}
                          onChange={e =>
                            setRuleForm({ ...ruleForm, secondary_threshold_source: e.target.value })
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-2 text-white text-xs"
                        >
                          <option value="profile_min">🔗 Mínima de Consigna</option>
                          <option value="profile_max">🔗 Máxima de Consigna</option>
                          <option value="manual">🔢 Número Manual</option>
                        </select>
                      </div>
                    </div>

                    {ruleForm.secondary_threshold_source === 'manual' ? (
                      <div>
                        <label className="text-xs text-neutral-400 block mb-1">Valor Fijo 2ª Condición</label>
                        <input
                          type="number"
                          step={ruleForm.secondary_parameter === 'vpd' ? '0.05' : '0.5'}
                          value={ruleForm.secondary_threshold_value}
                          onChange={e =>
                            setRuleForm({
                              ...ruleForm,
                              secondary_threshold_value: parseFloat(e.target.value),
                            })
                          }
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-1.5 text-white text-sm"
                        />
                      </div>
                    ) : (
                      secondaryModalPreview && (
                        <div className="bg-blue-950/30 border border-blue-800/40 rounded-lg px-3 py-2 text-xs text-blue-300 flex flex-wrap items-center justify-between gap-2">
                          <span>Límite 2ª condición ({activeProfile?.name}):</span>
                          <span className="font-mono">{secondaryModalPreview.resolvedPreview}</span>
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-neutral-400 block mb-1">
                    Histéresis (Margen de retorno a rango)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    value={ruleForm.hysteresis}
                    onChange={e =>
                      setRuleForm({ ...ruleForm, hysteresis: parseFloat(e.target.value) })
                    }
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>

                <div>
                  <label className="text-xs text-neutral-400 block mb-1">
                    Protección Compresor (Minutos)
                  </label>
                  <input
                    type="number"
                    value={ruleForm.cooldown_minutes}
                    onChange={e =>
                      setRuleForm({ ...ruleForm, cooldown_minutes: parseInt(e.target.value, 10) })
                    }
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm"
                  />
                </div>
              </div>

              {/* ACCIÓN A EJECUTAR: PERSONALIZADA TUYA WI-FI O COMANDO EXISTENTE */}
              <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                    Acción a Disparar cuando se cumpla la condición
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, actionMode: 'tuya_custom' })}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                        ruleForm.actionMode === 'tuya_custom'
                          ? 'bg-cyan-600/25 border-cyan-500 text-cyan-200'
                          : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                      }`}
                    >
                      📶 Aire Portátil Wi-Fi (Full Tuya)
                    </button>
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, actionMode: 'existing' })}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                        ruleForm.actionMode === 'existing'
                          ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                          : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                      }`}
                    >
                      📦 Comando / IR Guardado
                    </button>
                  </div>
                </div>

                {ruleForm.actionMode === 'tuya_custom' ? (
                  <div className="space-y-3 pt-2 border-t border-neutral-800/80 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setRuleForm({
                            ...ruleForm,
                            tuyaAction: { ...ruleForm.tuyaAction, power: true, timerMinutes: 0 },
                          })
                        }
                        className={`py-2 px-3 rounded-lg border font-bold ${
                          ruleForm.tuyaAction.power
                            ? 'bg-emerald-600/20 border-emerald-500 text-emerald-200'
                            : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                        }`}
                      >
                        🟢 Encender y Setear Parámetros
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRuleForm({
                            ...ruleForm,
                            tuyaAction: { ...ruleForm.tuyaAction, power: false, timerMinutes: 0 },
                          })
                        }
                        className={`py-2 px-3 rounded-lg border font-bold ${
                          !ruleForm.tuyaAction.power
                            ? 'bg-red-600/20 border-red-500 text-red-200'
                            : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                        }`}
                      >
                        🔴 Apagar Aire Portátil
                      </button>
                    </div>

                    {ruleForm.tuyaAction.power ? (
                      <>
                        <div className="grid grid-cols-4 gap-2">
                          {(
                            [
                              { id: 'cold', label: '❄️ Frío' },
                              { id: 'hot', label: '🔥 Calor' },
                              { id: 'wet', label: '💧 Deshum' },
                              { id: 'wind', label: '💨 Ventilador' },
                            ] as const
                          ).map(m => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() =>
                                setRuleForm({
                                  ...ruleForm,
                                  tuyaAction: { ...ruleForm.tuyaAction, mode: m.id },
                                })
                              }
                              className={`py-2 px-2 rounded-lg border font-semibold ${
                                ruleForm.tuyaAction.mode === m.id
                                  ? 'bg-cyan-600/25 border-cyan-500 text-cyan-200'
                                  : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>

                        {(ruleForm.tuyaAction.mode === 'cold' || ruleForm.tuyaAction.mode === 'hot') && (
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-900/70 border border-neutral-800 rounded-lg p-2.5">
                            <span className="text-neutral-400">Corte (°C):</span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setRuleForm({
                                    ...ruleForm,
                                    tuyaAction: { ...ruleForm.tuyaAction, thermostatMode: 'shelly_master' },
                                  })
                                }
                                className={`px-2 py-1 rounded border font-semibold ${
                                  ruleForm.tuyaAction.thermostatMode === 'shelly_master'
                                    ? 'bg-emerald-950/70 border-emerald-500 text-emerald-200'
                                    : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                                }`}
                              >
                                Maestro Shelly H&amp;T ({ruleForm.tuyaAction.mode === 'cold' ? '16°C' : '31°C'})
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setRuleForm({
                                    ...ruleForm,
                                    tuyaAction: { ...ruleForm.tuyaAction, thermostatMode: 'ac_internal' },
                                  })
                                }
                                className={`px-2 py-1 rounded border font-semibold ${
                                  ruleForm.tuyaAction.thermostatMode === 'ac_internal'
                                    ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                                    : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                                }`}
                              >
                                Interno AC
                              </button>
                              {ruleForm.tuyaAction.thermostatMode === 'ac_internal' && (
                                <input
                                  type="number"
                                  min={16}
                                  max={31}
                                  value={ruleForm.tuyaAction.temp_set}
                                  onChange={e =>
                                    setRuleForm({
                                      ...ruleForm,
                                      tuyaAction: {
                                        ...ruleForm.tuyaAction,
                                        temp_set: Math.min(31, Math.max(16, parseInt(e.target.value || '23', 10) || 23)),
                                      },
                                    })
                                  }
                                  className="w-14 bg-neutral-950 border border-cyan-700 rounded px-2 py-0.5 text-white font-mono text-center"
                                />
                              )}
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="text-[11px] text-neutral-400 block mb-1">Turbina</label>
                            <select
                              value={ruleForm.tuyaAction.windspeed}
                              onChange={e =>
                                setRuleForm({
                                  ...ruleForm,
                                  tuyaAction: { ...ruleForm.tuyaAction, windspeed: e.target.value as any },
                                })
                              }
                              className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white"
                            >
                              <option value="low">Baja</option>
                              <option value="med">Media</option>
                              <option value="high">Alta</option>
                              <option value="keep">Sin cambio</option>
                            </select>
                          </div>

                          <div>
                            <label className="text-[11px] text-neutral-400 block mb-1">Oscilación</label>
                            <select
                              value={ruleForm.tuyaAction.windshakeH}
                              onChange={e =>
                                setRuleForm({
                                  ...ruleForm,
                                  tuyaAction: { ...ruleForm.tuyaAction, windshakeH: e.target.value as TriStateToggle },
                                })
                              }
                              className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white"
                            >
                              <option value="keep">No tocar</option>
                              <option value="on">Activar</option>
                              <option value="off">Apagar</option>
                            </select>
                          </div>

                          <div>
                            <label className="text-[11px] text-neutral-400 block mb-1">Modo Sleep</label>
                            <select
                              value={ruleForm.tuyaAction.Sleeping_mode}
                              onChange={e =>
                                setRuleForm({
                                  ...ruleForm,
                                  tuyaAction: { ...ruleForm.tuyaAction, Sleeping_mode: e.target.value as TriStateToggle },
                                })
                              }
                              className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white"
                            >
                              <option value="keep">No tocar</option>
                              <option value="on">Activar</option>
                              <option value="off">Apagar</option>
                            </select>
                          </div>

                          <div>
                            <label className="text-[11px] text-neutral-400 block mb-1">Timer Off (m)</label>
                            <input
                              type="number"
                              min={0}
                              max={1440}
                              value={ruleForm.tuyaAction.timerMinutes}
                              onChange={e =>
                                setRuleForm({
                                  ...ruleForm,
                                  tuyaAction: {
                                    ...ruleForm.tuyaAction,
                                    timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                                  },
                                })
                              }
                              className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1.5 text-white font-mono"
                            />
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-between gap-2 bg-neutral-900/70 border border-neutral-800 rounded-lg p-2.5">
                        <span className="text-neutral-400">Timer Re-encendido Opcional (min):</span>
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={ruleForm.tuyaAction.timerMinutes}
                          onChange={e =>
                            setRuleForm({
                              ...ruleForm,
                              tuyaAction: {
                                ...ruleForm.tuyaAction,
                                timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                              },
                            })
                          }
                          className="w-24 bg-neutral-950 border border-neutral-700 rounded px-2 py-1 text-white font-mono"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <select
                    value={ruleForm.command_id}
                    onChange={e => setRuleForm({ ...ruleForm, command_id: e.target.value })}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm font-medium text-emerald-400"
                  >
                    <option value="">Selecciona una escena Wi-Fi, comando o secuencia...</option>
                    {(() => {
                      const tuyaCmds = commands.filter(c => c.hex_code?.startsWith('TUYA:'));
                      const macros = commands.filter(c => c.hex_code?.startsWith('MACRO:'));
                      const singles = commands.filter(
                        c => !c.hex_code?.startsWith('MACRO:') && !c.hex_code?.startsWith('TUYA:')
                      );
                      const groups: Record<string, Array<{ cmd: any; order: number }>> = {};
                      singles.forEach((cmd, idx) => {
                        const meta = parseCommandMeta(cmd, idx);
                        if (!groups[meta.equipment]) groups[meta.equipment] = [];
                        groups[meta.equipment].push({ cmd, order: meta.order });
                      });
                      Object.keys(groups).forEach(eq => {
                        groups[eq].sort((a, b) => a.order - b.order);
                      });

                      return (
                        <>
                          {tuyaCmds.length > 0 && (
                            <optgroup label="📶 Aire Portátil Wi-Fi (SmartLife / Tuya)">
                              {tuyaCmds.map(cmd => (
                                <option key={cmd.id} value={cmd.id}>
                                  📶 {cmd.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {macros.length > 0 && (
                            <optgroup label="🔄 Secuencias Guardadas (Macros IR)">
                              {macros.map(cmd => {
                                const mMeta = parseCommandMeta(cmd);
                                return (
                                  <option key={cmd.id} value={cmd.id}>
                                    🔄 [{mMeta.equipment}] {cmd.name}
                                  </option>
                                );
                              })}
                            </optgroup>
                          )}
                          {Object.entries(groups).map(([eq, list]) => (
                            <optgroup key={eq} label={`📦 Equipo IR: ${eq}`}>
                              {list.map((item, idx) => (
                                <option key={item.cmd.id} value={item.cmd.id}>
                                  #{idx + 1} ⚡ [{eq}] {item.cmd.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </>
                      );
                    })()}
                  </select>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6 border-t border-neutral-800 pt-4">
              <button
                onClick={() => setIsRuleModalOpen(false)}
                className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 rounded-lg text-sm"
              >
                Cancelar
              </button>
              <button
                onClick={handleSaveRule}
                disabled={saving}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-medium"
              >
                {saving ? 'Guardando...' : ruleForm.id ? 'Guardar Cambios' : 'Crear Regla'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
