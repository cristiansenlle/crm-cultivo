import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import mqtt from 'mqtt';
import { ShellyAPI } from '@/lib/shelly_api';
import { sanitizeTuyaProperties } from '@/lib/iot/tuyaClient';
import {
  DEFAULT_PHOTOPERIOD_SHELLY_ID,
  normalizeVpdConfig,
  readAutopilotControl,
  readShellySwitchesRuntime,
  updateAutopilotControl,
  upsertShellySwitchRuntime,
  type ShellySwitchRuntime,
} from '@/lib/iot/autopilotControl';

export const dynamic = 'force-dynamic';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const supabase = createClient(supabaseUrl, supabaseKey);

const TUYA_EQUIPMENT = 'Aire Portátil';

const KNOWN_SHELLY_SWITCHES = [
  { deviceId: 'shellyplus1-8813bf9f8878', name: 'Luz carpa 2', type: 'shelly_1plus' },
  { deviceId: 'shellyplus1-8813bf9fc354', name: 'Shelly Relé 1', type: 'shelly_1plus' },
  { deviceId: 'shelly1g4-a085e3b53e7c', name: 'Nuevo Shelly (Carpa 2)', type: 'shelly1g4' },
];

export interface ShellySwitchOption {
  deviceId: string;
  name: string;
  type: string;
  online: boolean;
  output: boolean | null;
  lastSeenAt: string | null;
}

function isShellySwitchId(deviceId: unknown, type?: unknown): deviceId is string {
  if (typeof deviceId !== 'string') return false;
  const id = deviceId.trim();
  if (!id.startsWith('shelly') || id.startsWith('shellyht')) return false;
  if (type === 'shellyhtg3') return false;
  return true;
}

function buildShellySwitchesList(
  dbDevices: any[],
  runtimeMap: Record<string, ShellySwitchRuntime>,
  assignedId: string
): ShellySwitchOption[] {
  const byId = new Map<string, { name: string; type: string }>();

  for (const item of KNOWN_SHELLY_SWITCHES) {
    byId.set(item.deviceId, { name: item.name, type: item.type });
  }
  for (const dev of dbDevices || []) {
    if (isShellySwitchId(dev?.device_id, dev?.type)) {
      const prev = byId.get(dev.device_id);
      byId.set(dev.device_id, {
        name: dev.name || prev?.name || dev.device_id,
        type: dev.type || prev?.type || 'shelly_1plus',
      });
    }
  }
  for (const [id, rt] of Object.entries(runtimeMap || {})) {
    if (isShellySwitchId(id)) {
      const prev = byId.get(id);
      byId.set(id, {
        name: rt?.name || prev?.name || id,
        type: prev?.type || 'shelly_switch',
      });
    }
  }
  if (assignedId && !byId.has(assignedId)) {
    byId.set(assignedId, { name: assignedId, type: 'shelly_switch' });
  }

  const nowMs = Date.now();
  const list: ShellySwitchOption[] = [];

  for (const [deviceId, meta] of byId.entries()) {
    const rt = runtimeMap?.[deviceId];
    const lastMs = rt?.lastSeenAt ? new Date(rt.lastSeenAt).getTime() : 0;
    const online = Boolean(rt?.online && lastMs > 0 && nowMs - lastMs < 180_000);
    const name = rt?.name || meta.name || deviceId;
    list.push({
      deviceId,
      name,
      type: meta.type,
      online,
      output: rt?.output ?? null,
      lastSeenAt: rt?.lastSeenAt ?? null,
    });
  }

  const getRank = (s: ShellySwitchOption) => {
    if (s.online && s.output === true) return 0;
    if (s.online && s.output === false) return 1;
    if (s.online) return 2;
    return 3;
  };

  return list.sort((a, b) => {
    const rDiff = getRank(a) - getRank(b);
    if (rDiff !== 0) return rDiff;
    if (a.deviceId === assignedId && b.deviceId !== assignedId) return -1;
    if (b.deviceId === assignedId && a.deviceId !== assignedId) return 1;
    return a.name.localeCompare(b.name);
  });
}

function resolvePhotoperiodState(
  assignedId: string,
  assignedName: string | null,
  shellySwitches: ShellySwitchOption[],
  latestLog: any
) {
  const assignedSwitch = shellySwitches.find(s => s.deviceId === assignedId);
  let isLightOn = true;
  let source: 'shelly_live' | 'device_logs' | 'fallback' = 'fallback';

  if (assignedSwitch?.online && typeof assignedSwitch.output === 'boolean') {
    isLightOn = assignedSwitch.output;
    source = 'shelly_live';
  } else if (latestLog && (latestLog.event === 'on' || latestLog.event === 'off')) {
    isLightOn = latestLog.event === 'on';
    source = 'device_logs';
  }

  return {
    isLightOn,
    photoperiodInfo: {
      deviceId: assignedId,
      name: assignedSwitch?.name || assignedName || assignedId,
      online: Boolean(assignedSwitch?.online),
      output: assignedSwitch?.output ?? null,
      isLightOn,
      source,
      lastSeenAt: assignedSwitch?.lastSeenAt || latestLog?.created_at || null,
    },
  };
}

async function probeShellySwitchLive(deviceId: string): Promise<{ online: boolean; output: boolean | null; name: string | null }> {
  const shelly = new ShellyAPI(deviceId);
  try {
    const status: any = await shelly.getStatus();
    const info: any = await shelly.getDeviceInfo().catch(() => null);
    const output = typeof status?.['switch:0']?.output === 'boolean' ? status['switch:0'].output : null;
    const name = info?.name || info?.device?.name || null;
    const nowIso = new Date().toISOString();
    upsertShellySwitchRuntime({
      deviceId,
      name: name ?? undefined,
      online: true,
      output: output ?? undefined,
      lastSeenAt: nowIso,
    });
    return { online: true, output, name };
  } catch {
    const map = upsertShellySwitchRuntime({
      deviceId,
      online: false,
    });
    const entry = map[deviceId];
    return { online: false, output: entry?.output ?? null, name: entry?.name ?? null };
  }
}

async function notifyMqttPhotoperiodRecheck(deviceId: string): Promise<void> {
  const broker = process.env.NODE_ENV === 'production' ? 'mqtt://127.0.0.1:1883' : 'mqtt://109.199.99.126:1883';
  await new Promise<void>(resolve => {
    let settled = false;
    const client = mqtt.connect(broker, { connectTimeout: 1500, reconnectPeriod: 0 });
    const done = () => {
      if (settled) return;
      settled = true;
      try {
        client.end(true);
      } catch {}
      resolve();
    };
    const timer = setTimeout(done, 1500);
    client.on('connect', () => {
      client.publish('cultivo/climate/photoperiod_recheck', JSON.stringify({ deviceId }), () => {
        clearTimeout(timer);
        done();
      });
    });
    client.on('error', () => {
      clearTimeout(timer);
      done();
    });
  });
}

type AutopilotSlotKey = 'cool' | 'heat' | 'dry' | 'off';

function parseMeta(deviceIp: string | null | undefined): Record<string, any> {
  try {
    if (typeof deviceIp === 'string' && deviceIp.trim().startsWith('{')) {
      return JSON.parse(deviceIp);
    }
  } catch {}
  return {};
}

function parseTuyaHex(hexCode: string | null | undefined): Record<string, any> | null {
  try {
    if (typeof hexCode === 'string' && hexCode.startsWith('TUYA:')) {
      return JSON.parse(hexCode.slice(5));
    }
  } catch {}
  return null;
}

function findMatchingSlotCommand(slot: AutopilotSlotKey, tuyaCmds: any[]) {
  const bySlot = tuyaCmds.find(c => parseMeta(c.device_ip).autopilotSlot === slot);
  if (bySlot) return bySlot;

  return tuyaCmds.find(c => {
    const props = parseTuyaHex(c.hex_code);
    if (!props) return false;
    if (slot === 'cool') return props.Power !== false && props.mode === 'cold';
    if (slot === 'heat') return props.Power !== false && props.mode === 'hot';
    if (slot === 'dry') return props.Power !== false && props.mode === 'wet';
    if (slot === 'off') return props.Power === false;
    return false;
  });
}

function buildAutopilotSlotPayload(slot: AutopilotSlotKey, cfg: any) {
  const thermostatMode: 'shelly_master' | 'ac_internal' =
    cfg?.thermostatMode === 'ac_internal' ? 'ac_internal' : 'shelly_master';

  if (slot === 'off') {
    const offProps: Record<string, any> = { Power: false };
    const tOn = Number(cfg?.timerMinutes || 0);
    if (Number.isFinite(tOn) && tOn > 0) offProps.TimerOn = Math.round(tOn);
    return {
      props: sanitizeTuyaProperties(offProps),
      thermostatMode: undefined,
    };
  }

  const raw: Record<string, any> = {
    Power: true,
    mode: slot === 'cool' ? 'cold' : slot === 'heat' ? 'hot' : 'wet',
  };

  if (slot === 'cool' || slot === 'heat') {
    if (thermostatMode === 'shelly_master') {
      raw.temp_set = slot === 'cool' ? 16 : 31;
    } else {
      raw.temp_set = Number.isFinite(Number(cfg?.temp_set))
        ? Number(cfg.temp_set)
        : slot === 'cool'
        ? 23
        : 21;
    }
  }

  if (cfg?.windspeed && cfg.windspeed !== 'keep') {
    raw.windspeed = cfg.windspeed;
  }
  if (cfg?.windshakeH === 'on' || cfg?.windshakeH === 'off') {
    raw.windshakeH = cfg.windshakeH === 'on';
  }
  if (cfg?.Sleeping_mode === 'on' || cfg?.Sleeping_mode === 'off') {
    raw.Sleeping_mode = cfg.Sleeping_mode === 'on';
  }
  const tOff = Number(cfg?.timerMinutes || 0);
  if (Number.isFinite(tOff) && tOff > 0) {
    raw.TimerOff = Math.round(tOff);
  }

  return {
    props: sanitizeTuyaProperties(raw),
    thermostatMode: slot === 'cool' || slot === 'heat' ? thermostatMode : undefined,
  };
}

// GET: Obtiene perfiles, reglas, comandos disponibles y logs recientes
export async function GET() {
  try {
    const autopilotControl = readAutopilotControl();
    const assignedShellyId = autopilotControl.photoperiodShellyId || DEFAULT_PHOTOPERIOD_SHELLY_ID;

    const [profilesRes, rulesRes, commandsRes, logsRes, telemetryRes, devicesRes, deviceLogsRes] = await Promise.all([
      supabase.from('climate_profiles').select('*').order('created_at', { ascending: true }),
      supabase
        .from('climate_automation_rules')
        .select('*, broadlink_commands(id, name, hex_code, device_ip)')
        .order('priority', { ascending: true })
        .order('created_at', { ascending: true }),
      supabase.from('broadlink_commands').select('id, name, hex_code, device_ip').order('created_at', { ascending: false }),
      supabase.from('climate_automation_logs').select('*').order('created_at', { ascending: false }).limit(20),
      supabase.from('daily_telemetry').select('*').order('created_at', { ascending: false }).limit(1),
      supabase.from('core_iot_devices').select('*'),
      supabase
        .from('device_logs')
        .select('*')
        .eq('source', 'mqtt_logger')
        .eq('device_ip', assignedShellyId)
        .order('created_at', { ascending: false })
        .limit(5),
    ]);

    const latestLightLog = (deviceLogsRes.data || []).find(l => l.event === 'on' || l.event === 'off') || deviceLogsRes.data?.[0];
    const runtimeMap = readShellySwitchesRuntime();
    const shellySwitches = buildShellySwitchesList(devicesRes.data || [], runtimeMap, assignedShellyId);
    const { isLightOn, photoperiodInfo } = resolvePhotoperiodState(
      assignedShellyId,
      autopilotControl.photoperiodShellyName,
      shellySwitches,
      latestLightLog
    );

    return NextResponse.json({
      success: true,
      profiles: profilesRes.data || [],
      rules: rulesRes.data || [],
      commands: commandsRes.data || [],
      logs: logsRes.data || [],
      latestTelemetry: telemetryRes.data?.[0] || null,
      devices: devicesRes.data || [],
      isLightOn,
      shellySwitches,
      photoperiodInfo,
      autopilotControl,
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST: Actualiza perfiles, reglas, piloto automático 4-en-1 Tuya o activa/desactiva automatización
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { action } = body;

    if (action === 'save_profile') {
      const { profile, activate } = body;
      const shouldActivate = Boolean(activate ?? profile?.is_active);
      const cleanProfile = {
        name: profile.name,
        phase: profile.phase || 'vegetative',
        is_active: shouldActivate,
        day_temp_min: Number(profile.day_temp_min),
        day_temp_max: Number(profile.day_temp_max),
        day_humidity_min: Number(profile.day_humidity_min),
        day_humidity_max: Number(profile.day_humidity_max),
        day_vpd_min: Number(profile.day_vpd_min),
        day_vpd_max: Number(profile.day_vpd_max),
        night_temp_min: Number(profile.night_temp_min),
        night_temp_max: Number(profile.night_temp_max),
        night_humidity_min: Number(profile.night_humidity_min),
        night_humidity_max: Number(profile.night_humidity_max),
        night_vpd_min: Number(profile.night_vpd_min),
        night_vpd_max: Number(profile.night_vpd_max),
      };

      if (profile.id) {
        if (shouldActivate) {
          await supabase.from('climate_profiles').update({ is_active: false }).neq('id', profile.id);
        }
        const { data, error } = await supabase
          .from('climate_profiles')
          .update(cleanProfile)
          .eq('id', profile.id)
          .select()
          .single();
        if (error) throw error;
        return NextResponse.json({ success: true, profile: data, message: 'Perfil guardado con éxito' });
      } else {
        if (shouldActivate) {
          await supabase.from('climate_profiles').update({ is_active: false }).neq('id', '00000000-0000-0000-0000-000000000000');
        }
        const { data, error } = await supabase
          .from('climate_profiles')
          .insert([cleanProfile])
          .select()
          .single();
        if (error) throw error;
        return NextResponse.json({ success: true, profile: data, message: 'Nuevo perfil creado con éxito' });
      }
    }

    if (action === 'set_active_profile') {
      const { profileId } = body;
      await supabase.from('climate_profiles').update({ is_active: false }).neq('id', profileId);
      const { error } = await supabase.from('climate_profiles').update({ is_active: true }).eq('id', profileId);
      if (error) throw error;
      return NextResponse.json({ success: true, message: 'Perfil activado' });
    }

    if (action === 'delete_profile') {
      const { profileId } = body;
      const { data: allProfiles, error: listError } = await supabase.from('climate_profiles').select('id, is_active');
      if (listError) throw listError;
      if (!allProfiles || allProfiles.length <= 1) {
        return NextResponse.json({ success: false, error: 'No puedes eliminar el único perfil existente.' }, { status: 400 });
      }
      const target = allProfiles.find(p => p.id === profileId);
      if (!target) {
        return NextResponse.json({ success: false, error: 'Perfil no encontrado.' }, { status: 404 });
      }
      if (target.is_active) {
        return NextResponse.json({ success: false, error: 'Activa otro perfil antes de eliminar el perfil activo.' }, { status: 400 });
      }
      const { error } = await supabase.from('climate_profiles').delete().eq('id', profileId);
      if (error) throw error;
      return NextResponse.json({ success: true, message: 'Perfil eliminado con éxito' });
    }

    if (action === 'set_autopilot_control') {
      const current = readAutopilotControl();
      const patch: Record<string, any> = {};

      if (body.manualOverrideMinutes !== undefined && Number.isFinite(Number(body.manualOverrideMinutes))) {
        patch.manualOverrideMinutes = Math.max(0, Math.min(240, Math.round(Number(body.manualOverrideMinutes))));
      }
      if (typeof body.nightQuietMode === 'boolean') {
        patch.nightQuietMode = body.nightQuietMode;
      }
      if (body.staleSensorTimeoutMin !== undefined && Number.isFinite(Number(body.staleSensorTimeoutMin))) {
        patch.staleSensorTimeoutMin = Math.max(0, Math.min(240, Math.round(Number(body.staleSensorTimeoutMin))));
      }
      if (body.strategy === 'vpd_smart' || body.strategy === 'classic_rules') {
        patch.strategy = body.strategy;
        if (body.masterMode === undefined) {
          patch.lastDecision = {
            ...(current.lastDecision || {}),
            status: 'idle',
            headline:
              body.strategy === 'vpd_smart'
                ? 'Modo Inteligente por VPD activado — esperando próxima lectura Shelly H&T'
                : 'Modo Reglas Clásicas P1–P4 activado — esperando próxima lectura Shelly H&T',
            detail: null,
            evaluatedAt: new Date().toISOString(),
          };
        }
      }
      if (body.vpdConfig && typeof body.vpdConfig === 'object') {
        patch.vpdConfig = normalizeVpdConfig(body.vpdConfig, current.vpdConfig);
      }

      let nextShellyId: string | null = null;
      if (typeof body.photoperiodShellyId === 'string' && body.photoperiodShellyId.trim().length > 0) {
        const trimmedShellyId = body.photoperiodShellyId.trim();
        nextShellyId = trimmedShellyId;
        const probed = await probeShellySwitchLive(trimmedShellyId);
        patch.photoperiodShellyId = trimmedShellyId;
        patch.photoperiodShellyName = probed.name || current.photoperiodShellyName || null;
      }

      if (body.masterMode === 'auto') {
        patch.masterMode = 'auto';
        patch.pauseUntil = null;
        patch.pauseReason = null;
        patch.lastDecision = {
          ...(current.lastDecision || {}),
          status: 'idle',
          headline: 'Piloto Automático reactivado — esperando próxima evaluación o lectura Shelly H&T',
          detail: null,
          evaluatedAt: new Date().toISOString(),
        };
      } else if (body.masterMode === 'paused') {
        const mins = Math.max(1, Math.min(480, Math.round(Number(body.pauseMinutes || 30))));
        patch.masterMode = 'paused';
        patch.pauseUntil = new Date(Date.now() + mins * 60_000).toISOString();
        patch.pauseReason = 'user_pause';
        patch.lastDecision = {
          ...(current.lastDecision || {}),
          status: 'paused',
          headline: `Piloto Automático en PAUSA por ${mins} min`,
          detail: 'Pausado manualmente desde la barra de control maestro.',
          evaluatedAt: new Date().toISOString(),
        };
      } else if (body.masterMode === 'manual') {
        patch.masterMode = 'manual';
        patch.pauseUntil = null;
        patch.pauseReason = null;
        patch.lastDecision = {
          ...(current.lastDecision || {}),
          status: 'manual',
          headline: 'Piloto Automático en modo MANUAL — control 100% directo',
          detail: 'El motor automático no enviará órdenes al Aire Portátil hasta volver a AUTO.',
          evaluatedAt: new Date().toISOString(),
        };
      }

      const autopilotControl = updateAutopilotControl(patch);

      if (nextShellyId) {
        await notifyMqttPhotoperiodRecheck(nextShellyId);
        const [devicesRes, deviceLogsRes] = await Promise.all([
          supabase.from('core_iot_devices').select('*'),
          supabase
            .from('device_logs')
            .select('*')
            .eq('source', 'mqtt_logger')
            .eq('device_ip', nextShellyId)
            .order('created_at', { ascending: false })
            .limit(5),
        ]);
        const latestLightLog = (deviceLogsRes.data || []).find(l => l.event === 'on' || l.event === 'off') || deviceLogsRes.data?.[0];
        const shellySwitches = buildShellySwitchesList(devicesRes.data || [], readShellySwitchesRuntime(), nextShellyId);
        const { isLightOn, photoperiodInfo } = resolvePhotoperiodState(
          nextShellyId,
          autopilotControl.photoperiodShellyName,
          shellySwitches,
          latestLightLog
        );
        return NextResponse.json({ success: true, autopilotControl, isLightOn, photoperiodInfo, shellySwitches });
      }

      return NextResponse.json({ success: true, autopilotControl });
    }

    if (action === 'refresh_photoperiod_shelly') {
      const autopilotControl = readAutopilotControl();
      const assignedId = autopilotControl.photoperiodShellyId || DEFAULT_PHOTOPERIOD_SHELLY_ID;
      const [devicesRes, deviceLogsRes] = await Promise.all([
        supabase.from('core_iot_devices').select('*'),
        supabase
          .from('device_logs')
          .select('*')
          .eq('source', 'mqtt_logger')
          .eq('device_ip', assignedId)
          .order('created_at', { ascending: false })
          .limit(5),
      ]);

      const initialList = buildShellySwitchesList(devicesRes.data || [], readShellySwitchesRuntime(), assignedId);
      const probedList = await Promise.all(initialList.map(s => probeShellySwitchLive(s.deviceId)));
      const assignedIdx = initialList.findIndex(s => s.deviceId === assignedId);
      let updatedControl = autopilotControl;
      if (assignedIdx >= 0 && probedList[assignedIdx]?.name && probedList[assignedIdx].name !== autopilotControl.photoperiodShellyName) {
        updatedControl = updateAutopilotControl({ photoperiodShellyName: probedList[assignedIdx].name });
      }

      await notifyMqttPhotoperiodRecheck(assignedId);
      const shellySwitches = buildShellySwitchesList(devicesRes.data || [], readShellySwitchesRuntime(), assignedId);
      const latestLightLog = (deviceLogsRes.data || []).find(l => l.event === 'on' || l.event === 'off') || deviceLogsRes.data?.[0];
      const { isLightOn, photoperiodInfo } = resolvePhotoperiodState(
        assignedId,
        updatedControl.photoperiodShellyName,
        shellySwitches,
        latestLightLog
      );

      return NextResponse.json({
        success: true,
        isLightOn,
        photoperiodInfo,
        shellySwitches,
        autopilotControl: updatedControl,
      });
    }

    if (action === 'sync_tuya_autopilot') {
      const { profileId, hysteresis, cooldown_minutes, slots } = body;
      if (!slots || typeof slots !== 'object') {
        return NextResponse.json({ success: false, error: 'Falta configuración de slots del piloto automático.' }, { status: 400 });
      }

      const [profilesRes, cmdsRes, rulesRes] = await Promise.all([
        supabase.from('climate_profiles').select('*'),
        supabase.from('broadlink_commands').select('*').ilike('hex_code', 'TUYA:%').order('created_at', { ascending: true }),
        supabase.from('climate_automation_rules').select('*'),
      ]);

      const profiles = profilesRes.data || [];
      const activeProfile =
        (profileId ? profiles.find(p => p.id === profileId) : null) ||
        profiles.find(p => p.is_active) ||
        profiles[0] ||
        null;

      const tuyaCmds = cmdsRes.data || [];
      const existingRules = rulesRes.data || [];
      const deviceId = (process.env.TUYA_AC_DEVICE_ID || 'bfd5f245b9296a38e88pdi').trim();

      const cleanHyst = Number.isFinite(Number(hysteresis)) ? Math.max(0, Number(hysteresis)) : 1.0;
      const cleanCooldown = Number.isFinite(Number(cooldown_minutes)) ? Math.max(1, parseInt(String(cooldown_minutes), 10)) : 10;

      const SLOT_SPECS: Record<
        AutopilotSlotKey,
        {
          order: number;
          priority: number;
          cmdName: string;
          ruleName: string;
          target_parameter: string;
          condition: string;
          threshold_source: string;
          threshold_value: number;
          action_type: 'activate' | 'deactivate';
          secondary_parameter: string | null;
          secondary_condition: string | null;
          secondary_threshold_source: string;
          secondary_threshold_value: number | null;
        }
      > = {
        cool: {
          order: 1,
          priority: 1,
          cmdName: 'Aire Portátil — Piloto Frío',
          ruleName: 'Aire Portátil — Enfriar (Sobre Máx Consigna)',
          target_parameter: 'temperature',
          condition: 'greater_than',
          threshold_source: 'profile_max',
          threshold_value: Number(activeProfile?.day_temp_max ?? 27),
          action_type: 'activate',
          secondary_parameter: null,
          secondary_condition: null,
          secondary_threshold_source: 'manual',
          secondary_threshold_value: null,
        },
        heat: {
          order: 2,
          priority: 2,
          cmdName: 'Aire Portátil — Piloto Calor',
          ruleName: 'Aire Portátil — Calefaccionar (Bajo Mín Consigna)',
          target_parameter: 'temperature',
          condition: 'less_than',
          threshold_source: 'profile_min',
          threshold_value: Number(activeProfile?.day_temp_min ?? 24),
          action_type: 'activate',
          secondary_parameter: null,
          secondary_condition: null,
          secondary_threshold_source: 'manual',
          secondary_threshold_value: null,
        },
        dry: {
          order: 3,
          priority: 3,
          cmdName: 'Aire Portátil — Piloto Deshumidificar',
          ruleName: 'Aire Portátil — Deshumidificar (Hum Alta sin Frío)',
          target_parameter: 'humidity',
          condition: 'greater_than',
          threshold_source: 'profile_max',
          threshold_value: Number(activeProfile?.day_humidity_max ?? 65),
          action_type: 'activate',
          secondary_parameter: 'temperature',
          secondary_condition: 'gte',
          secondary_threshold_source: 'profile_min',
          secondary_threshold_value: Number(activeProfile?.day_temp_min ?? 24),
        },
        off: {
          order: 4,
          priority: 4,
          cmdName: 'Aire Portátil — Piloto Apagar',
          ruleName: 'Aire Portátil — Apagar (En Rango Consigna)',
          target_parameter: 'all_climate',
          condition: 'less_than',
          threshold_source: 'profile_in_range',
          threshold_value: Number(activeProfile?.day_temp_max ?? 27),
          action_type: 'deactivate',
          secondary_parameter: null,
          secondary_condition: null,
          secondary_threshold_source: 'manual',
          secondary_threshold_value: null,
        },
      };

      const slotOrder: AutopilotSlotKey[] = ['cool', 'heat', 'dry', 'off'];
      for (const slotKey of slotOrder) {
        const spec = SLOT_SPECS[slotKey];
        const cfg = slots[slotKey] || {};
        const { props, thermostatMode } = buildAutopilotSlotPayload(slotKey, cfg);
        const existingCmd = findMatchingSlotCommand(slotKey, tuyaCmds);

        const cmdRow = {
          name: existingCmd?.name && !parseMeta(existingCmd.device_ip).autopilotSlot ? existingCmd.name : spec.cmdName,
          hex_code: 'TUYA:' + JSON.stringify(props),
          device_ip: JSON.stringify({
            equipment: TUYA_EQUIPMENT,
            order: spec.order,
            ip: `tuya:${deviceId}`,
            powerEffect: slotKey === 'off' ? 'off' : 'on',
            autopilotSlot: slotKey,
            ...(thermostatMode ? { thermostatMode } : {}),
          }),
        };

        let resolvedCmdId = existingCmd?.id as string | undefined;
        if (resolvedCmdId) {
          const { error: updCmdErr } = await supabase.from('broadlink_commands').update(cmdRow).eq('id', resolvedCmdId);
          if (updCmdErr) throw updCmdErr;
        } else {
          const { data: insCmd, error: insCmdErr } = await supabase
            .from('broadlink_commands')
            .insert([cmdRow])
            .select()
            .single();
          if (insCmdErr) throw insCmdErr;
          resolvedCmdId = insCmd.id;
          tuyaCmds.push(insCmd);
        }

        const existingRule =
          existingRules.find(r => r.command_id === resolvedCmdId) ||
          existingRules.find(r => r.name === spec.ruleName);

        const rulePayload = {
          profile_id: activeProfile?.id || null,
          name: spec.ruleName,
          mode: slotKey === 'off' ? 'both' : (cfg.photoperiod || 'both'),
          target_parameter: spec.target_parameter,
          condition: spec.condition,
          threshold_source: spec.threshold_source,
          threshold_value: spec.threshold_value,
          hysteresis: cleanHyst,
          cooldown_minutes: cleanCooldown,
          priority: spec.priority,
          secondary_parameter: spec.secondary_parameter,
          secondary_condition: spec.secondary_condition,
          secondary_threshold_source: spec.secondary_threshold_source,
          secondary_threshold_value: spec.secondary_threshold_value,
          action_type: spec.action_type,
          command_id: resolvedCmdId,
          is_active: Boolean(cfg.enabled),
        };

        if (existingRule) {
          const { error: updRuleErr } = await supabase
            .from('climate_automation_rules')
            .update(rulePayload)
            .eq('id', existingRule.id);
          if (updRuleErr) throw updRuleErr;
        } else {
          const { error: insRuleErr } = await supabase
            .from('climate_automation_rules')
            .insert([rulePayload]);
          if (insRuleErr) throw insRuleErr;
        }
      }

      return NextResponse.json({
        success: true,
        message: 'Piloto automático 4-en-1 del Aire Portátil sincronizado con tus Consignas Shelly H&T.',
      });
    }

    if (action === 'save_rule') {
      const { rule, tuyaAction } = body;
      let resolvedCommandId = rule.command_id || null;

      // Si la regla define una acción Wi-Fi Tuya inline, crear o actualizar su comando TUYA:
      if (tuyaAction && tuyaAction.properties) {
        const cleanProps = sanitizeTuyaProperties(tuyaAction.properties);
        if (cleanProps.TimerOn === 0) delete cleanProps.TimerOn;
        if (cleanProps.TimerOff === 0) delete cleanProps.TimerOff;
        if (tuyaAction.thermostatMode === 'shelly_master' && cleanProps.Power !== false) {
          if (cleanProps.mode === 'cold') cleanProps.temp_set = 16;
          else if (cleanProps.mode === 'hot') cleanProps.temp_set = 31;
        }

        const deviceId = (process.env.TUYA_AC_DEVICE_ID || 'bfd5f245b9296a38e88pdi').trim();
        const existingCmdId = tuyaAction.commandId || resolvedCommandId;
        let existingMeta: Record<string, any> = {};
        if (existingCmdId) {
          const { data: exCmd } = await supabase
            .from('broadlink_commands')
            .select('*')
            .eq('id', existingCmdId)
            .maybeSingle();
          if (exCmd && exCmd.hex_code?.startsWith('TUYA:')) {
            existingMeta = parseMeta(exCmd.device_ip);
          }
        }

        const cmdRow = {
          name: String(tuyaAction.name || `Aire Portátil — ${rule.name || 'Personalizado'}`).trim(),
          hex_code: 'TUYA:' + JSON.stringify(cleanProps),
          device_ip: JSON.stringify({
            equipment: TUYA_EQUIPMENT,
            order: typeof existingMeta.order === 'number' ? existingMeta.order : 10,
            ip: `tuya:${deviceId}`,
            powerEffect: cleanProps.Power === false ? 'off' : 'on',
            ...(existingMeta.autopilotSlot ? { autopilotSlot: existingMeta.autopilotSlot } : {}),
            ...(tuyaAction.thermostatMode ? { thermostatMode: tuyaAction.thermostatMode } : {}),
          }),
        };

        if (existingCmdId && Object.keys(existingMeta).length > 0) {
          const { error: uErr } = await supabase.from('broadlink_commands').update(cmdRow).eq('id', existingCmdId);
          if (uErr) throw uErr;
          resolvedCommandId = existingCmdId;
        } else {
          const { data: iCmd, error: iErr } = await supabase
            .from('broadlink_commands')
            .insert([cmdRow])
            .select()
            .single();
          if (iErr) throw iErr;
          resolvedCommandId = iCmd.id;
        }
      }

      const cleanRule = {
        profile_id: rule.profile_id || null,
        name: String(rule.name || '').trim(),
        mode: rule.mode || 'both',
        target_parameter: rule.target_parameter || 'temperature',
        condition: rule.condition || 'greater_than',
        threshold_source: rule.threshold_source || 'manual',
        threshold_value: Number.isFinite(Number(rule.threshold_value)) ? Number(rule.threshold_value) : 0,
        hysteresis: Number.isFinite(Number(rule.hysteresis)) ? Number(rule.hysteresis) : 1.0,
        cooldown_minutes: Number.isFinite(Number(rule.cooldown_minutes)) ? parseInt(String(rule.cooldown_minutes), 10) : 10,
        priority: Number.isFinite(Number(rule.priority)) ? parseInt(String(rule.priority), 10) : 10,
        secondary_parameter: rule.secondary_parameter || null,
        secondary_condition: rule.secondary_parameter ? (rule.secondary_condition || 'gte') : null,
        secondary_threshold_source: rule.secondary_parameter ? (rule.secondary_threshold_source || 'profile_min') : 'manual',
        secondary_threshold_value:
          rule.secondary_parameter && rule.secondary_threshold_value !== null && rule.secondary_threshold_value !== undefined && rule.secondary_threshold_value !== ''
            ? Number(rule.secondary_threshold_value)
            : null,
        action_type: rule.action_type || 'auto',
        command_id: resolvedCommandId,
        is_active: rule.is_active !== false,
      };

      if (rule.id) {
        const { error } = await supabase.from('climate_automation_rules').update(cleanRule).eq('id', rule.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('climate_automation_rules').insert([cleanRule]);
        if (error) throw error;
      }
      return NextResponse.json({ success: true, message: 'Regla guardada con éxito' });
    }

    if (action === 'toggle_rule') {
      const { ruleId, isActive } = body;
      const { error } = await supabase.from('climate_automation_rules').update({ is_active: isActive }).eq('id', ruleId);
      if (error) throw error;
      return NextResponse.json({ success: true, message: 'Estado de regla actualizado' });
    }

    if (action === 'delete_rule') {
      const { ruleId } = body;
      const { error } = await supabase.from('climate_automation_rules').delete().eq('id', ruleId);
      if (error) throw error;
      return NextResponse.json({ success: true, message: 'Regla eliminada' });
    }

    return NextResponse.json({ success: false, error: 'Acción no válida' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
