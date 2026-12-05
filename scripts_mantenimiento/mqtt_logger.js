const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mqtt = require('mqtt');

let SUPABASE_URL = "";
let SUPABASE_ANON_KEY = "";
let TUYA_API_ENDPOINT = "https://openapi.tuyaeu.com";
let TUYA_ACCESS_ID = "";
let TUYA_ACCESS_SECRET = "";
let TUYA_AC_DEVICE_ID = "";
try {
  let envFile = fs.readFileSync('/opt/crm-cannabis-next/.env.local', 'utf8');
  envFile = envFile.replace(/^\uFEFF/, '');
  envFile.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    if (trimmed.startsWith('NEXT_PUBLIC_SUPABASE_URL=')) SUPABASE_URL = trimmed.split('NEXT_PUBLIC_SUPABASE_URL=')[1].trim();
    if (trimmed.startsWith('NEXT_PUBLIC_SUPABASE_ANON_KEY=')) SUPABASE_ANON_KEY = trimmed.split('NEXT_PUBLIC_SUPABASE_ANON_KEY=')[1].trim();
    if (trimmed.startsWith('TUYA_API_ENDPOINT=')) TUYA_API_ENDPOINT = trimmed.split('TUYA_API_ENDPOINT=')[1].trim().replace(/\/+$/, '');
    if (trimmed.startsWith('TUYA_ACCESS_ID=')) TUYA_ACCESS_ID = trimmed.split('TUYA_ACCESS_ID=')[1].trim();
    if (trimmed.startsWith('TUYA_ACCESS_SECRET=')) TUYA_ACCESS_SECRET = trimmed.split('TUYA_ACCESS_SECRET=')[1].trim();
    if (trimmed.startsWith('TUYA_AC_DEVICE_ID=')) TUYA_AC_DEVICE_ID = trimmed.split('TUYA_AC_DEVICE_ID=')[1].trim();
  });
} catch(e) {
  console.error("Error reading env file:", e);
}

console.log("Iniciando mqtt_logger...");

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error("Faltan credenciales de Supabase en /opt/crm-cannabis-next/.env.local");
  process.exit(1);
}

const client = mqtt.connect('mqtt://127.0.0.1:1883', { clientId: 'crm-mqtt-logger-fix6-' + Math.random().toString(16).substr(2, 8) });
const deviceNames = {};
const lastPhytoSaveTime = {};

async function insertSupabase(table, payload) {
    try {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                'Content-Type': 'application/json',
                'Prefer': 'return=minimal'
            },
            body: JSON.stringify(payload)
        });
        if (!res.ok) {
            const err = await res.text();
            console.error(`Error Supabase insert [${table}]:`, res.status, err);
            return { error: new Error(err) };
        }
        return { data: true, error: null };
    } catch(e) {
        console.error(`Fetch error [${table}]:`, e);
        return { error: e };
    }
}

async function getSupabase(table) {
    try {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
            method: 'GET',
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            }
        });
        if (!res.ok) return { data: null };
        const data = await res.json();
        return { data };
    } catch(e) {
        console.error(`Fetch error [${table}]:`, e);
        return { data: null };
    }
}

const scriptTimers = {};
const pendingNotifications = {};
const lastNotifiedState = {};

// ==========================================
// ESTADO Y EVALUADOR DE CLIMATIZACIÓN AUTOMÁTICA
// ==========================================
let isLightOn = true;
let lastKnownTC = null;
let lastKnownRH = null;
let lastKnownVPD = null;
let lastAutomationEval = 0;
const ruleCooldowns = {};


let cameraAutoCaptureTimer = null;
let cameraAutoPreStopTimer = null;

const CAPTURES_DIR = fs.existsSync('/var/www/captures/crop_vision')
  ? '/var/www/captures/crop_vision'
  : path.resolve(__dirname, '..', 'next-app', 'public', 'captures');
const CAMERA_RUNTIME_STATUS_PATH = path.join(CAPTURES_DIR, 'camera_runtime_status.json');
const STREAM_WATCHDOG_MAX_MS = 240 * 1000;      // 4 minutos máximo por sesión
const PRE_HOURLY_STOP_GUARD_MS = 3550 * 1000;   // 59m10s (50s antes de captura horaria RPi 3600s)
const PRE_HOURLY_STOP_MAX_MS = 3630 * 1000;     // 60m30s (fin de ventana preventiva)
let lastPreHourlyGuardCaptureIso = null;

let cameraRuntimeStatus = {
  last_heartbeat_at: null,
  streaming: false,
  cpu_temp: null,
  last_event: null,
  last_event_at: null,
  last_stream_start_at: null,
  last_capture_at: null,
  updated_at: null
};

function getLatestCenitalCaptureIso() {
  try {
    if (!fs.existsSync(CAPTURES_DIR)) return null;
    const files = fs.readdirSync(CAPTURES_DIR).filter(f => /^cenital_.*\.(jpg|jpeg|png)$/i.test(f));
    let maxMtime = 0;
    for (const file of files) {
      const st = fs.statSync(path.join(CAPTURES_DIR, file));
      if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
    }
    return maxMtime > 0 ? new Date(maxMtime).toISOString() : null;
  } catch (e) {
    return null;
  }
}

function syncLatestCaptureTimestamp() {
  const latestCaptureIso = getLatestCenitalCaptureIso();
  if (!latestCaptureIso) return;
  const prevMs = cameraRuntimeStatus.last_capture_at ? new Date(cameraRuntimeStatus.last_capture_at).getTime() : 0;
  const diskMs = new Date(latestCaptureIso).getTime();
  if (!prevMs || diskMs > prevMs) {
    cameraRuntimeStatus.last_capture_at = latestCaptureIso;
  }
}

function persistCameraRuntimeStatus() {
  try {
    if (!fs.existsSync(CAPTURES_DIR)) {
      fs.mkdirSync(CAPTURES_DIR, { recursive: true });
    }
    cameraRuntimeStatus.updated_at = new Date().toISOString();
    fs.writeFileSync(CAMERA_RUNTIME_STATUS_PATH, JSON.stringify(cameraRuntimeStatus, null, 2), 'utf8');
  } catch (e) {
    console.warn('[VISION RUNTIME] Error persistiendo camera_runtime_status.json:', e.message);
  }
}

function initCameraRuntimeStatus() {
  try {
    if (fs.existsSync(CAMERA_RUNTIME_STATUS_PATH)) {
      const saved = JSON.parse(fs.readFileSync(CAMERA_RUNTIME_STATUS_PATH, 'utf8'));
      cameraRuntimeStatus = { ...cameraRuntimeStatus, ...saved };
    }
  } catch (e) {
    console.warn('[VISION RUNTIME] Error leyendo camera_runtime_status.json:', e.message);
  }

  syncLatestCaptureTimestamp();
  persistCameraRuntimeStatus();
}

function publishCameraStreamStop(reason) {
  try {
    if (!client.connected) return;
    client.publish('cultivo/camera/commands', JSON.stringify({
      cmd: 'stream_stop',
      reason,
      requested_at: new Date().toISOString()
    }), { qos: 1 });
    cameraRuntimeStatus.streaming = false;
    cameraRuntimeStatus.last_stream_start_at = null;
    persistCameraRuntimeStatus();
    console.log(`[VISION GUARD] 🛑 stream_stop preventivo enviado (${reason}).`);
  } catch (e) {
    console.error('[VISION GUARD] Error enviando stream_stop:', e.message);
  }
}

initCameraRuntimeStatus();

// Watchdog Servidor Anti-Deadlock (cada 10s)
setInterval(() => {
  const streamActive = Boolean(cameraRuntimeStatus.streaming || cameraRuntimeStatus.last_stream_start_at);
  if (!streamActive) return;

  const nowMs = Date.now();
  const startMs = cameraRuntimeStatus.last_stream_start_at
    ? new Date(cameraRuntimeStatus.last_stream_start_at).getTime()
    : 0;

  if (startMs > 0 && (nowMs - startMs) >= STREAM_WATCHDOG_MAX_MS) {
    publishCameraStreamStop('server_timeout_guard');
    return;
  }

  syncLatestCaptureTimestamp();

  if (
    cameraRuntimeStatus.last_capture_at &&
    cameraRuntimeStatus.last_capture_at !== lastPreHourlyGuardCaptureIso &&
    (startMs === 0 || (nowMs - startMs) >= 20000)
  ) {
    const capMs = new Date(cameraRuntimeStatus.last_capture_at).getTime();
    const elapsedMs = nowMs - capMs;
    if (!Number.isNaN(capMs) && elapsedMs >= PRE_HOURLY_STOP_GUARD_MS && elapsedMs <= PRE_HOURLY_STOP_MAX_MS) {
      lastPreHourlyGuardCaptureIso = cameraRuntimeStatus.last_capture_at;
      publishCameraStreamStop('pre_hourly_capture_guard');
    }
  }
}, 10000);

function getCameraShellyConfig() {
  try {
    const gridPath = '/var/www/captures/crop_vision/plant_grid.json';
    if (fs.existsSync(gridPath)) {
      const grid = JSON.parse(fs.readFileSync(gridPath, 'utf8'));
      return {
        linked_shelly_device_id: grid.linked_shelly_device_id || 'shellyplus1-8813bf9f8878',
        linked_shelly_name: grid.linked_shelly_name || 'Shelly Iluminación Carpa (8813bf9f8878)',
        only_capture_when_shelly_on: grid.only_capture_when_shelly_on !== false,
        auto_capture_on_shelly_on: grid.auto_capture_on_shelly_on !== false
      };
    }
  } catch (e) {
    console.warn('[VISION AUTO] Error leyendo plant_grid.json:', e.message);
  }
  return {
    linked_shelly_device_id: 'shellyplus1-8813bf9f8878',
    linked_shelly_name: 'Shelly Iluminación Carpa (8813bf9f8878)',
    only_capture_when_shelly_on: true,
    auto_capture_on_shelly_on: true
  };
}

function publishCameraLightState(shellyId, isOn) {
  try {
    const cfg = getCameraShellyConfig();
    const payload = {
      linked_shelly_device_id: shellyId || cfg.linked_shelly_device_id,
      is_on: Boolean(isOn),
      only_capture_when_shelly_on: cfg.only_capture_when_shelly_on,
      capture_enabled: !cfg.only_capture_when_shelly_on || Boolean(isOn),
      updated_at: new Date().toISOString()
    };
    client.publish('cultivo/camera/light_state', JSON.stringify(payload), { retain: true, qos: 1 });
  } catch (e) {
    console.error('[VISION AUTO] Error publicando light_state:', e.message);
  }
}

const SHELLY_SWITCHES_RUNTIME_FILE = '/opt/crm-cannabis-next/shelly_switches_runtime.json';
const DEFAULT_PHOTOPERIOD_SHELLY_ID = 'shellyplus1-8813bf9f8878';
const KNOWN_SHELLY_SWITCH_IDS = [
  'shellyplus1-8813bf9f8878',
  'shellyplus1-8813bf9fc354',
  'shelly1g4-a085e3b53e7c',
];
let shellySwitchRuntime = {};
let shellyPollTimer = null;

try {
  if (fs.existsSync(SHELLY_SWITCHES_RUNTIME_FILE)) {
    const parsedRt = JSON.parse(fs.readFileSync(SHELLY_SWITCHES_RUNTIME_FILE, 'utf8'));
    if (parsedRt && typeof parsedRt === 'object' && !Array.isArray(parsedRt)) {
      shellySwitchRuntime = parsedRt;
    }
  }
} catch (e) {}

function writeShellySwitchesRuntimeAtomic() {
  try {
    const dir = path.dirname(SHELLY_SWITCHES_RUNTIME_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${SHELLY_SWITCHES_RUNTIME_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(shellySwitchRuntime, null, 2), 'utf8');
    fs.renameSync(tmp, SHELLY_SWITCHES_RUNTIME_FILE);
  } catch (e) {
    console.warn('[SHELLY RT] Error escribiendo runtime:', e.message);
  }
}

function saveShellySwitchRuntime(deviceId, patch = {}) {
  if (!deviceId || deviceId.startsWith('shellyht')) return;
  const prev = shellySwitchRuntime[deviceId];
  const nowIso = new Date().toISOString();
  shellySwitchRuntime[deviceId] = {
    deviceId,
    name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : prev?.name || deviceNames[deviceId] || null,
    online: typeof patch.online === 'boolean' ? patch.online : Boolean(prev?.online),
    output: typeof patch.output === 'boolean' ? patch.output : prev?.output ?? null,
    lastSeenAt: typeof patch.lastSeenAt === 'string' ? patch.lastSeenAt : prev?.lastSeenAt || null,
    updatedAt: nowIso,
  };
  writeShellySwitchesRuntimeAtomic();
}

function pollAllShellySwitches(extraIds = []) {
  const ctrl = readAutopilotControl();
  const camCfg = getCameraShellyConfig();
  const idSet = new Set([
    ...KNOWN_SHELLY_SWITCH_IDS,
    ctrl.photoperiodShellyId || DEFAULT_PHOTOPERIOD_SHELLY_ID,
    camCfg.linked_shelly_device_id,
    ...Object.keys(shellySwitchRuntime),
    ...Object.keys(deviceNames),
    ...(Array.isArray(extraIds) ? extraIds : []),
  ]);
  const nowMs = Date.now();
  let dirty = false;

  for (const id of idSet) {
    if (!id || typeof id !== 'string' || !id.startsWith('shelly') || id.startsWith('shellyht')) continue;
    const prev = shellySwitchRuntime[id];
    const lastMs = prev?.lastSeenAt ? new Date(prev.lastSeenAt).getTime() : 0;
    if (prev && prev.online && (!lastMs || nowMs - lastMs > 150000)) {
      shellySwitchRuntime[id] = { ...prev, online: false, updatedAt: new Date(nowMs).toISOString() };
      dirty = true;
    }
    client.publish(`${id}/rpc`, JSON.stringify({ id: 998, src: 'logger_rpc', method: 'Switch.GetStatus', params: { id: 0 } }));
    client.publish(`${id}/rpc`, JSON.stringify({ id: 999, src: 'logger_rpc', method: 'Shelly.GetDeviceInfo' }));
  }

  if (dirty) writeShellySwitchesRuntimeAtomic();
}

async function initPhotoperiodState() {
  try {
    const ctrl = readAutopilotControl();
    const assignedId = ctrl.photoperiodShellyId || DEFAULT_PHOTOPERIOD_SHELLY_ID;
    const res = await fetch(`${SUPABASE_URL}/rest/v1/device_logs?source=eq.mqtt_logger&device_ip=eq.${encodeURIComponent(assignedId)}&order=created_at.desc&limit=5`, {
      headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` }
    });
    if (res.ok) {
      const logs = await res.json();
      const lightLog = logs?.find(l => l.event === 'on' || l.event === 'off');
      if (lightLog) {
        isLightOn = lightLog.event === 'on';
        console.log(`[CLIMA AUTO] 💡 Fotoperiodo inicial recuperado de BD (${assignedId}): ${isLightOn ? 'DÍA (Luces ON)' : 'NOCHE (Luces OFF)'}`);
      }
    }
  } catch (e) {
    console.error("[CLIMA AUTO] Error al recuperar fotoperiodo inicial:", e.message);
  }
}
setImmediate(() => initPhotoperiodState());

const BROADLINK_EQUIPMENT_STATE_FILE = '/tmp/broadlink_equipment_state.json';

function parseBroadlinkCommandMeta(cmd) {
  const raw = cmd?.device_ip || '';
  let equipment = 'Climatizador';
  let powerEffect = null;

  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.equipment) equipment = String(parsed.equipment).trim();
      if (parsed.powerEffect === 'on' || parsed.powerEffect === 'off' || parsed.powerEffect === 'toggle') {
        powerEffect = parsed.powerEffect;
      }
    } catch (e) {}
  }

  const lowerName = (cmd?.name || '').toLowerCase();
  if (!raw || !raw.trim().startsWith('{')) {
    if (lowerName.includes('aire') || lowerName.includes('split') || lowerName.includes('ac ')) equipment = 'Aire Acondicionado';
    else if (lowerName.includes('deshum')) equipment = 'Deshumidificador';
    else if (lowerName.includes('calefac') || lowerName.includes('estufa')) equipment = 'Calefactor';
    else if (lowerName.includes('ventil') || lowerName.includes('extrac')) equipment = 'Ventilación';
  }

  if (!powerEffect) {
    if (lowerName.includes('on/off') || lowerName.includes('encendido apagado') || lowerName.includes('encendido/apagado')) {
      powerEffect = 'toggle';
    } else if (lowerName.includes('apagar') && !lowerName.includes('encend')) {
      powerEffect = 'off';
    } else {
      powerEffect = 'on';
    }
  }

  return { equipment, powerEffect };
}

function readBroadlinkEquipmentStore() {
  try {
    if (fs.existsSync(BROADLINK_EQUIPMENT_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BROADLINK_EQUIPMENT_STATE_FILE, 'utf8'));
      return {
        equipmentStates: parsed.equipmentStates && typeof parsed.equipmentStates === 'object' ? parsed.equipmentStates : {},
        executingSequence: parsed.executingSequence || null
      };
    }
  } catch (e) {}
  return { equipmentStates: {}, executingSequence: null };
}

function updateBroadlinkEquipmentState(equipment, statePatch, executingSeq = undefined) {
  try {
    const store = readBroadlinkEquipmentStore();
    if (equipment && statePatch) {
      const prev = store.equipmentStates[equipment];
      let resolvedPower = statePatch.powerState;
      if (!resolvedPower) {
        if (statePatch.powerEffect === 'toggle') {
          resolvedPower = prev?.powerState === 'on' ? 'off' : 'on';
        } else {
          resolvedPower = statePatch.powerEffect === 'off' ? 'off' : 'on';
        }
      }
      store.equipmentStates[equipment] = {
        equipment,
        powerState: resolvedPower === 'off' ? 'off' : 'on',
        activeCommandId: statePatch.activeCommandId !== undefined ? statePatch.activeCommandId : (prev?.activeCommandId ?? null),
        activeCommandName: statePatch.activeCommandName !== undefined ? statePatch.activeCommandName : (prev?.activeCommandName ?? null),
        activeMode: statePatch.activeMode !== undefined ? statePatch.activeMode : (prev?.activeMode ?? null),
        isSequence: statePatch.isSequence !== undefined ? Boolean(statePatch.isSequence) : Boolean(prev?.isSequence),
        steps: statePatch.steps !== undefined ? statePatch.steps : prev?.steps,
        source: statePatch.source || 'automation',
        ruleName: statePatch.ruleName !== undefined ? statePatch.ruleName : null,
        updatedAt: new Date().toISOString()
      };
    }
    if (executingSeq !== undefined) {
      store.executingSequence = executingSeq;
    }
    fs.writeFileSync(BROADLINK_EQUIPMENT_STATE_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (e) {
    console.warn('[BROADLINK STATE] Error actualizando estado de equipo:', e.message);
  }
}

const equipmentLastAutoSwitch = {};

// ==========================================
// CONTROL MAESTRO DE PILOTO AUTOMÁTICO & WATCHDOG
// ==========================================
const AUTOPILOT_CONTROL_FILE = '/opt/crm-cannabis-next/autopilot_control.json';
let lastShellyTelemetryAt = null;
let lastWaterAlertAt = 0;
let lastOfflineAlertAt = 0;
let lastSafetyCutoffAt = 0;
let lastVpdFanAdjustAt = 0;
const tuyaRuntimeMeta = {
  online: null,
  offlineSince: null,
  waterFull: false,
  sensorErrors: [],
  power: null,
  activeMode: null,
  tempSet: null,
  windspeed: null,
  windshakeH: null,
  sleepingMode: null,
  lastAutoCommandAt: 0,
};

const DEFAULT_VPD_CONFIG = {
  allowCool: true,
  allowDry: true,
  allowHeat: true,
  autoFanSpeed: true,
  swingHorizontal: false,
  idleAction: 'off',
  hysteresisKpa: 0.05,
  cooldownMinutes: 10,
};

const DEFAULT_COMPRESSOR_GUARD = {
  lastOffAt: null,
  lastOnAt: null,
  dryAirLatch: false,
  recentStarts: [],
};

function normalizeCompressorGuard(input) {
  const src = input && typeof input === 'object' ? input : {};
  const nowMs = Date.now();
  const validStart = (v) => {
    if (typeof v !== 'string') return false;
    const ms = new Date(v).getTime();
    return Number.isFinite(ms) && nowMs - ms < 3600000;
  };
  return {
    lastOffAt: typeof src.lastOffAt === 'string' && !Number.isNaN(new Date(src.lastOffAt).getTime()) ? src.lastOffAt : null,
    lastOnAt: typeof src.lastOnAt === 'string' && !Number.isNaN(new Date(src.lastOnAt).getTime()) ? src.lastOnAt : null,
    dryAirLatch: Boolean(src.dryAirLatch),
    recentStarts: Array.isArray(src.recentStarts) ? src.recentStarts.filter(validStart).slice(-10) : [],
  };
}

function normalizeVpdConfig(input, base = DEFAULT_VPD_CONFIG) {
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
      ? Math.max(5, Math.min(30, Math.round(coolRaw)))
      : base.cooldownMinutes,
  };
}

function defaultAutopilotControl() {
  return {
    masterMode: 'auto',
    strategy: 'vpd_smart',
    pauseUntil: null,
    pauseReason: null,
    manualOverrideMinutes: 30,
    nightQuietMode: false,
    staleSensorTimeoutMin: 40,
    photoperiodShellyId: DEFAULT_PHOTOPERIOD_SHELLY_ID,
    photoperiodShellyName: null,
    vpdConfig: { ...DEFAULT_VPD_CONFIG },
    compressorGuard: { ...DEFAULT_COMPRESSOR_GUARD, recentStarts: [] },
    lastDecision: null,
    updatedAt: new Date().toISOString(),
  };
}

function writeAutopilotControlAtomic(store) {
  try {
    const dir = path.dirname(AUTOPILOT_CONTROL_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${AUTOPILOT_CONTROL_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, AUTOPILOT_CONTROL_FILE);
  } catch (e) {
    console.warn('[AUTOPILOT CTRL] Error escribiendo estado:', e.message);
  }
}

function readAutopilotControl() {
  const defaults = defaultAutopilotControl();
  try {
    if (fs.existsSync(AUTOPILOT_CONTROL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTOPILOT_CONTROL_FILE, 'utf8'));
      const store = {
        masterMode: parsed.masterMode === 'paused' || parsed.masterMode === 'manual' ? parsed.masterMode : 'auto',
        strategy: parsed.strategy === 'classic_rules' ? 'classic_rules' : 'vpd_smart',
        pauseUntil: typeof parsed.pauseUntil === 'string' ? parsed.pauseUntil : null,
        pauseReason: parsed.pauseReason === 'user_pause' || parsed.pauseReason === 'manual_override' ? parsed.pauseReason : null,
        manualOverrideMinutes: Number.isFinite(Number(parsed.manualOverrideMinutes))
          ? Math.max(0, Math.min(240, Math.round(Number(parsed.manualOverrideMinutes))))
          : defaults.manualOverrideMinutes,
        nightQuietMode: Boolean(parsed.nightQuietMode),
        staleSensorTimeoutMin: Number.isFinite(Number(parsed.staleSensorTimeoutMin))
          ? Math.max(0, Math.min(240, Math.round(Number(parsed.staleSensorTimeoutMin))))
          : defaults.staleSensorTimeoutMin,
        photoperiodShellyId:
          typeof parsed.photoperiodShellyId === 'string' && parsed.photoperiodShellyId.trim().length > 0
            ? parsed.photoperiodShellyId.trim()
            : defaults.photoperiodShellyId,
        photoperiodShellyName:
          typeof parsed.photoperiodShellyName === 'string' && parsed.photoperiodShellyName.trim().length > 0
            ? parsed.photoperiodShellyName.trim()
            : null,
        vpdConfig: normalizeVpdConfig(parsed.vpdConfig, defaults.vpdConfig),
        compressorGuard: normalizeCompressorGuard(parsed.compressorGuard),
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
          writeAutopilotControlAtomic(store);
        }
      }
      return store;
    }
  } catch (e) {}
  return defaults;
}

function writeAutopilotControl(patch) {
  const current = readAutopilotControl();
  const next = {
    ...current,
    ...patch,
    vpdConfig: patch.vpdConfig ? normalizeVpdConfig(patch.vpdConfig, current.vpdConfig) : current.vpdConfig,
    compressorGuard: patch.compressorGuard
      ? normalizeCompressorGuard({ ...current.compressorGuard, ...patch.compressorGuard })
      : current.compressorGuard,
    updatedAt: new Date().toISOString(),
  };
  writeAutopilotControlAtomic(next);
  return next;
}

async function notifyClimateWhatsApp(message) {
  try {
    const response = await fetch('http://127.0.0.1:5007/send-message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '5491156548820@c.us', message }),
    });
    if (!response.ok) {
      console.warn('[CLIMA WA] Server respondió status:', response.status);
    }
  } catch (e) {
    // Ignorar fallo si servicio WhatsApp no está levantado
  }
}

async function initLastShellyTelemetryAt() {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/daily_telemetry?select=created_at&order=created_at.desc&limit=1`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` }
    });
    if (res.ok) {
      const rows = await res.json();
      if (rows?.[0]?.created_at) {
        const ts = new Date(rows[0].created_at).getTime();
        if (!Number.isNaN(ts)) lastShellyTelemetryAt = ts;
      }
    }
  } catch (e) {}
}
initLastShellyTelemetryAt();

// ==========================================
// CLIENTE TUYA CLOUD v2.0 (AIRE PORTÁTIL WI-FI)
// ==========================================
let tuyaTokenCache = { accessToken: null, expiresAt: 0 };

function isTuyaConfigured() {
  return Boolean(TUYA_ACCESS_ID && TUYA_ACCESS_SECRET && TUYA_AC_DEVICE_ID);
}

function buildTuyaSignHeaders(method, urlPath, bodyStr, accessToken) {
  const t = Date.now().toString();
  const bodyHash = crypto.createHash('sha256').update(bodyStr || '', 'utf8').digest('hex');
  const stringToSign = [method.toUpperCase(), bodyHash, '', urlPath].join('\n');
  const signPayload = accessToken
    ? `${TUYA_ACCESS_ID}${accessToken}${t}${stringToSign}`
    : `${TUYA_ACCESS_ID}${t}${stringToSign}`;
  const sign = crypto
    .createHmac('sha256', TUYA_ACCESS_SECRET)
    .update(signPayload, 'utf8')
    .digest('hex')
    .toUpperCase();

  const headers = {
    client_id: TUYA_ACCESS_ID,
    sign,
    t,
    sign_method: 'HMAC-SHA256',
  };
  if (accessToken) headers.access_token = accessToken;
  if (bodyStr) headers['Content-Type'] = 'application/json';
  return headers;
}

async function getTuyaAccessToken(forceRefresh = false) {
  if (!TUYA_ACCESS_ID || !TUYA_ACCESS_SECRET) {
    throw new Error('Faltan credenciales TUYA_ACCESS_ID / TUYA_ACCESS_SECRET');
  }
  const now = Date.now();
  if (!forceRefresh && tuyaTokenCache.accessToken && now < tuyaTokenCache.expiresAt) {
    return tuyaTokenCache.accessToken;
  }
  const urlPath = '/v1.0/token?grant_type=1';
  const headers = buildTuyaSignHeaders('GET', urlPath, '');
  const res = await fetch(`${TUYA_API_ENDPOINT}${urlPath}`, { method: 'GET', headers });
  const data = await res.json();
  if (!data?.success || !data?.result?.access_token) {
    throw new Error(`Tuya auth error (${data?.code || res.status}): ${data?.msg || 'Token fallido'}`);
  }
  const ttlSec = Number(data.result.expire_time || 7200);
  tuyaTokenCache = {
    accessToken: data.result.access_token,
    expiresAt: now + Math.max(60, ttlSec - 300) * 1000,
  };
  return tuyaTokenCache.accessToken;
}

async function tuyaRequest(method, urlPath, bodyObj) {
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const execute = async (forceRefresh) => {
    const token = await getTuyaAccessToken(forceRefresh);
    const headers = buildTuyaSignHeaders(method, urlPath, bodyStr, token);
    const res = await fetch(`${TUYA_API_ENDPOINT}${urlPath}`, {
      method,
      headers,
      body: bodyStr || undefined,
    });
    return res.json();
  };

  let data = await execute(false);
  if (!data?.success && (data?.code === 1010 || data?.code === 1011)) {
    tuyaTokenCache = { accessToken: null, expiresAt: 0 };
    data = await execute(true);
  }
  if (!data?.success) {
    throw new Error(`Tuya API error (${data?.code ?? 'unknown'}): ${data?.msg || 'Solicitud fallida'}`);
  }
  return data;
}

async function issueTuyaProperties(propsObj, deviceId) {
  const targetId = (deviceId || TUYA_AC_DEVICE_ID || '').trim();
  if (!targetId) throw new Error('TUYA_AC_DEVICE_ID no configurado.');
  if (!propsObj || typeof propsObj !== 'object' || Object.keys(propsObj).length === 0) {
    throw new Error('Propiedades Tuya vacías.');
  }
  const urlPath = `/v2.0/cloud/thing/${targetId}/shadow/properties/issue`;
  const keys = Object.keys(propsObj);
  if (propsObj.Power === true && keys.length > 1) {
    await tuyaRequest('POST', urlPath, { properties: JSON.stringify({ Power: true }) });
    await new Promise(r => setTimeout(r, 450));
    const { Power: _omit, ...rest } = propsObj;
    return tuyaRequest('POST', urlPath, { properties: JSON.stringify(rest) });
  }
  return tuyaRequest('POST', urlPath, { properties: JSON.stringify(propsObj) });
}

function describeTuyaProps(props) {
  if (!props.Power) {
    const offParts = ['Apagado'];
    if (typeof props.TimerOn === 'number' && props.TimerOn > 0) offParts.push(`Timer ON ${props.TimerOn}m`);
    return offParts.join(' • ');
  }
  const modeNames = { cold: 'Frío', hot: 'Calor', wet: 'Deshumidificar', wind: 'Ventilador' };
  const fanNames = { low: 'Baja', med: 'Media', high: 'Alta' };
  const parts = [];
  if (props.mode && modeNames[props.mode]) parts.push(modeNames[props.mode]);
  if (typeof props.temp_set === 'number' && props.mode !== 'wet' && props.mode !== 'wind') {
    parts.push(`${props.temp_set}°C`);
  }
  if (props.windspeed && fanNames[props.windspeed]) parts.push(`Vel. ${fanNames[props.windspeed]}`);
  if (props.windshakeH === true) parts.push('Oscilación');
  if (props.Sleeping_mode === true) parts.push('Sleep');
  if (typeof props.TimerOff === 'number' && props.TimerOff > 0) parts.push(`Apagar en ${props.TimerOff}m`);
  return parts.join(' • ') || 'Encendido';
}

let lastTuyaWaterWarnAt = 0;
async function syncTuyaAcDigitalTwin() {
  if (!isTuyaConfigured()) return;
  try {
    const [thing, shadow] = await Promise.all([
      tuyaRequest('GET', `/v2.0/cloud/thing/${TUYA_AC_DEVICE_ID}`),
      tuyaRequest('GET', `/v2.0/cloud/thing/${TUYA_AC_DEVICE_ID}/shadow/properties`),
    ]);
    const isOnline = Boolean(thing?.result?.is_online);
    tuyaRuntimeMeta.online = isOnline;
    if (!isOnline) {
      if (!tuyaRuntimeMeta.offlineSince) tuyaRuntimeMeta.offlineSince = Date.now();
    } else {
      tuyaRuntimeMeta.offlineSince = null;
    }

    const propList = shadow?.result?.properties || [];
    const props = {};
    for (const p of propList) {
      props[p.code] = p.value;
    }

    const faultCode = Number(props.Fault || 0) || 0;
    tuyaRuntimeMeta.waterFull = (faultCode & 4) !== 0;
    tuyaRuntimeMeta.sensorErrors = [];
    if ((faultCode & 1) !== 0) tuyaRuntimeMeta.sensorErrors.push('E1');
    if ((faultCode & 2) !== 0) tuyaRuntimeMeta.sensorErrors.push('E2');
    tuyaRuntimeMeta.power = typeof props.Power === 'boolean' ? props.Power : null;
    tuyaRuntimeMeta.activeMode = props.mode || null;
    tuyaRuntimeMeta.tempSet = typeof props.temp_set === 'number' ? props.temp_set : null;
    tuyaRuntimeMeta.windspeed = props.windspeed || null;
    tuyaRuntimeMeta.windshakeH = typeof props.windshakeH === 'boolean' ? props.windshakeH : null;
    tuyaRuntimeMeta.sleepingMode = typeof props.Sleeping_mode === 'boolean' ? props.Sleeping_mode : null;

    if (tuyaRuntimeMeta.waterFull && Date.now() - lastTuyaWaterWarnAt > 15 * 60 * 1000) {
      lastTuyaWaterWarnAt = Date.now();
      console.warn('[TUYA AC] ⚠️ ALERTA: Tanque de agua del Aire Portátil lleno (warter_full).');
    }
    if (tuyaRuntimeMeta.waterFull && Date.now() - lastWaterAlertAt > 60 * 60 * 1000) {
      lastWaterAlertAt = Date.now();
      notifyClimateWhatsApp('⚠️ *ALERTA CLIMA*: El *Aire Portátil* reporta depósito de agua lleno (`warter_full`). Vaciá el tanque para evitar paradas.');
    }

    const nextPowerState = props.Power ? 'on' : 'off';
    const liveLabel = describeTuyaProps(props);
    const store = readBroadlinkEquipmentStore();
    const prev = store.equipmentStates['Aire Portátil'];
    const powerFlipped = prev && prev.powerState !== nextPowerState;
    const modeNames = { cold: 'Frío', hot: 'Calor', wet: 'Deshumidificar', wind: 'Ventilador' };
    const expectedModeWord = props.mode ? modeNames[props.mode] : null;
    const modeMatchesPrev =
      prev?.activeCommandName &&
      expectedModeWord &&
      prev.activeCommandName.toLowerCase().includes(expectedModeWord.toLowerCase());

    const keepPrevMetadata = prev && !powerFlipped && (nextPowerState === 'off' || modeMatchesPrev);

    // Detección automática de intervención manual externa (SmartLife o botón físico)
    const ctrl = readAutopilotControl();
    if (powerFlipped && Date.now() - tuyaRuntimeMeta.lastAutoCommandAt > 90000) {
      const extGuardPatch =
        nextPowerState === 'off'
          ? { lastOffAt: new Date().toISOString() }
          : { lastOnAt: new Date().toISOString() };
      const nextGuard = { ...normalizeCompressorGuard(ctrl.compressorGuard), ...extGuardPatch };

      if (ctrl.masterMode === 'auto' && ctrl.manualOverrideMinutes > 0) {
        const pauseUntil = new Date(Date.now() + ctrl.manualOverrideMinutes * 60000).toISOString();
        console.log(`[CLIMA AUTO] ✋ Cambio manual externo detectado en Aire Portátil (${nextPowerState.toUpperCase()}) -> pausando piloto ${ctrl.manualOverrideMinutes} min.`);
        writeAutopilotControl({
          masterMode: 'paused',
          pauseReason: 'manual_override',
          pauseUntil,
          compressorGuard: nextGuard,
          lastDecision: {
            ...(ctrl.lastDecision || {}),
            status: 'paused',
            headline: `Respeto de control manual activo (${ctrl.manualOverrideMinutes} min)`,
            detail: `Cambio manual externo detectado (${nextPowerState === 'on' ? 'encendido' : 'apagado'} desde SmartLife o equipo físico).`,
            deviceOnline: isOnline,
            waterFull: tuyaRuntimeMeta.waterFull,
            evaluatedAt: new Date().toISOString(),
          },
        });
      } else {
        writeAutopilotControl({ compressorGuard: nextGuard });
      }
    }

    // Watchdog anti-congelamiento / sensor Shelly H&T congelado
    const isShellyMasterRunning =
      (props.mode === 'cold' && props.temp_set === 16) ||
      (props.mode === 'hot' && props.temp_set === 31) ||
      prev?.source === 'automation';
    if (
      ctrl.staleSensorTimeoutMin > 0 &&
      props.Power === true &&
      isOnline &&
      lastShellyTelemetryAt &&
      isShellyMasterRunning &&
      Date.now() - lastShellyTelemetryAt > ctrl.staleSensorTimeoutMin * 60000 &&
      Date.now() - lastSafetyCutoffAt > 30 * 60000
    ) {
      lastSafetyCutoffAt = Date.now();
      tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
      const staleMin = Math.round((Date.now() - lastShellyTelemetryAt) / 60000);
      console.warn(`[WATCHDOG CLIMA] 🛑 Shelly H&T sin lecturas hace ${staleMin} min con Aire Portátil encendido -> Corte de seguridad ejecutado!`);
      try {
        await issueTuyaProperties({ Power: false }, TUYA_AC_DEVICE_ID);
        updateBroadlinkEquipmentState('Aire Portátil', {
          powerState: 'off',
          activeCommandId: null,
          activeCommandName: `Corte de seguridad (Shelly H&T sin señal hace ${staleMin}m)`,
          activeMode: props.mode || null,
          isSequence: false,
          source: 'automation',
          ruleName: 'Watchdog Shelly H&T',
        });
        await insertSupabase('climate_automation_logs', {
          rule_id: null,
          event_description: `🛑 Watchdog Seguridad: Shelly H&T sin lecturas hace ${staleMin} min (> ${ctrl.staleSensorTimeoutMin} min)`,
          triggered_value: lastKnownTC ?? 0,
          mode: isLightOn ? 'day' : 'night',
          command_name: 'Corte de seguridad Aire Portátil',
        });
        writeAutopilotControl({
          lastDecision: {
            status: 'safety_cutoff',
            headline: `🛑 Corte de seguridad ejecutado (Shelly H&T sin señal hace ${staleMin} min)`,
            detail: 'Se apagó el Aire Portátil para evitar enfriamiento/calentamiento continuo.',
            deviceOnline: isOnline,
            waterFull: tuyaRuntimeMeta.waterFull,
            lastShellyAt: new Date(lastShellyTelemetryAt).toISOString(),
            evaluatedAt: new Date().toISOString(),
          },
        });
        notifyClimateWhatsApp(`🛑 *CORTE DE SEGURIDAD CLIMA*: El sensor Shelly H&T lleva *${staleMin} min* sin reportar y el Aire Portátil estaba encendido. Se apagó automáticamente por seguridad.`);
        return;
      } catch (cutoffErr) {
        console.error('[WATCHDOG CLIMA] Error en corte de seguridad:', cutoffErr.message);
      }
    }

    updateBroadlinkEquipmentState('Aire Portátil', {
      powerState: nextPowerState,
      activeCommandId: keepPrevMetadata ? prev.activeCommandId : null,
      activeCommandName: keepPrevMetadata && prev.activeCommandName ? prev.activeCommandName : liveLabel,
      activeMode: props.mode || null,
      isSequence: false,
      source: keepPrevMetadata ? (prev.source || 'manual_sync') : 'manual_sync',
      ruleName: keepPrevMetadata ? (prev.ruleName ?? null) : null,
    });
  } catch (e) {
    console.warn('[TUYA AC] Error sincronizando estado:', e.message);
  }
}

if (isTuyaConfigured()) {
  setTimeout(() => {
    syncTuyaAcDigitalTwin().then(() => {
      console.log(`[TUYA AC] ❄️ Sincronización Wi-Fi activa para dispositivo ${TUYA_AC_DEVICE_ID}.`);
    });
  }, 5000);
  setInterval(syncTuyaAcDigitalTwin, 60000);
}

function getProfileBound(profile, mode, param, bound) {
  if (!profile) return null;
  const prefix = mode === 'night' ? 'night' : 'day';
  const colParam = param === 'temperature' ? 'temp' : param === 'humidity' ? 'humidity' : 'vpd';
  const val = Number(profile[`${prefix}_${colParam}_${bound}`]);
  return Number.isFinite(val) ? val : null;
}

function getLiveParamValue(param, tC, rh, vpdLeaf) {
  if (param === 'temperature') return tC;
  if (param === 'humidity') return rh;
  if (param === 'vpd') return vpdLeaf;
  return tC;
}

function evaluateSingleCondition(param, cond, source, manualVal, hysteresis, activeProfile, mode, tC, rh, vpdLeaf, extraCtx = {}) {
  const hyst = Math.max(0, Number(hysteresis) || 0);
  const src = source || 'manual';

  if (src === 'profile_in_range') {
    if (param === 'all_climate') {
      const tMin = getProfileBound(activeProfile, mode, 'temperature', 'min');
      const tMax = getProfileBound(activeProfile, mode, 'temperature', 'max');
      const hMin = getProfileBound(activeProfile, mode, 'humidity', 'min');
      const hMax = getProfileBound(activeProfile, mode, 'humidity', 'max');
      if (tMin === null || tMax === null || hMin === null || hMax === null) {
        return { met: false, label: 'Consigna incompleta', measuredValue: tC };
      }
      const effTempHyst = Math.min(hyst, Math.max(0, (tMax - tMin) * 0.45));
      const effHumHyst = Math.min(Math.max(2, hyst * 2), Math.max(0, (hMax - hMin) * 0.45));
      const tLow = Number((tMin + effTempHyst).toFixed(2));
      const tHigh = Number((tMax - effTempHyst).toFixed(2));
      const hHigh = Number((hMax - effHumHyst).toFixed(1));

      const hasHumRule = extraCtx.hasActiveHumidityRule !== false;
      const eqMode = extraCtx.currentEquipmentMode || null;

      if (eqMode === 'cold') {
        if (tC < tMin) {
          return {
            met: true,
            label: `Corte seguridad Frío (Temp ${tC}°C < Mín ${tMin}°C)`,
            measuredValue: tC
          };
        }
        const met = tC <= tHigh && (!hasHumRule || rh <= hHigh);
        return {
          met,
          label: hasHumRule
            ? `Frío en rango (${tC}°C <= ${tHigh}°C y Hum <= ${hHigh}%)`
            : `Frío en rango (Temp <= ${tHigh}°C)`,
          measuredValue: tC
        };
      }

      if (eqMode === 'hot') {
        if (tC > tMax) {
          return {
            met: true,
            label: `Corte seguridad Calor (Temp ${tC}°C > Máx ${tMax}°C)`,
            measuredValue: tC
          };
        }
        return {
          met: tC >= tLow,
          label: `Calor en rango (Temp >= ${tLow}°C)`,
          measuredValue: tC
        };
      }

      if (eqMode === 'wet') {
        if (tC < tMin) {
          return {
            met: true,
            label: `Corte Deshumidificar (Temp ${tC}°C < Mín ${tMin}°C)`,
            measuredValue: rh
          };
        }
        return {
          met: rh <= hHigh,
          label: `Deshumidificar en rango (Hum <= ${hHigh}%)`,
          measuredValue: rh
        };
      }

      const met = tC >= tLow && tC <= tHigh && (!hasHumRule || rh <= hHigh);
      return {
        met,
        label: hasHumRule
          ? `Todo en rango Consigna (${tLow}–${tHigh}°C y Hum <= ${hHigh}%)`
          : `Temp en rango Consigna (${tLow}–${tHigh}°C)`,
        measuredValue: tC
      };
    }

    const pMin = getProfileBound(activeProfile, mode, param, 'min');
    const pMax = getProfileBound(activeProfile, mode, param, 'max');
    const val = getLiveParamValue(param, tC, rh, vpdLeaf);
    if (pMin === null || pMax === null) {
      return { met: false, label: 'Consigna incompleta', measuredValue: val };
    }
    const effHyst = Math.min(hyst, Math.max(0, (pMax - pMin) * 0.45));
    const low = Number((pMin + effHyst).toFixed(2));
    const high = Number((pMax - effHyst).toFixed(2));
    const met = val >= low && val <= high;
    return {
      met,
      label: `${param} en Consigna (${low}–${high})`,
      measuredValue: val
    };
  }

  const val = getLiveParamValue(param, tC, rh, vpdLeaf);
  let target = Number(manualVal);
  let sourceTag = 'Manual';
  if (src === 'profile_max') {
    const bound = getProfileBound(activeProfile, mode, param, 'max');
    if (bound === null) return { met: false, label: 'Consigna Máx no definida', measuredValue: val };
    target = bound;
    sourceTag = 'Consigna Máx';
  } else if (src === 'profile_min') {
    const bound = getProfileBound(activeProfile, mode, param, 'min');
    if (bound === null) return { met: false, label: 'Consigna Mín no definida', measuredValue: val };
    target = bound;
    sourceTag = 'Consigna Mín';
  }

  if (!Number.isFinite(target)) {
    return { met: false, label: 'Umbral inválido', measuredValue: val };
  }

  let effTarget = target;
  let met = false;
  let opLabel = '>';

  if (src === 'profile_max' && cond === 'less_than') {
    effTarget = Number((target - hyst).toFixed(2));
    met = val <= effTarget;
    opLabel = '<=';
  } else if (src === 'profile_min' && cond === 'greater_than') {
    effTarget = Number((target + hyst).toFixed(2));
    met = val >= effTarget;
    opLabel = '>=';
  } else if (cond === 'greater_than') {
    met = val > effTarget;
    opLabel = '>';
  } else if (cond === 'less_than') {
    met = val < effTarget;
    opLabel = '<';
  } else if (cond === 'gte') {
    met = val >= effTarget;
    opLabel = '>=';
  } else if (cond === 'lte') {
    met = val <= effTarget;
    opLabel = '<=';
  }

  return {
    met,
    label: `${param} ${opLabel} ${effTarget} [${sourceTag} ${mode === 'day' ? 'Día' : 'Noche'}]`,
    measuredValue: val
  };
}

async function evaluateVpdSmartAutopilot(tC, rh, vpdLeaf, activeProfile, mode, autopilotCtrl, store, now) {
  const shellyIso = lastShellyTelemetryAt ? new Date(lastShellyTelemetryAt).toISOString() : null;
  const saveVpdDecision = (dec) => {
    writeAutopilotControl({
      lastDecision: {
        ...dec,
        photoperiod: mode,
        tC,
        rh,
        vpd: vpdLeaf,
        deviceOnline: tuyaRuntimeMeta.online,
        waterFull: tuyaRuntimeMeta.waterFull,
        lastShellyAt: shellyIso,
        evaluatedAt: new Date(now).toISOString(),
      },
    });
  };

  if (tuyaRuntimeMeta.waterFull) {
    saveVpdDecision({
      status: 'water_full',
      headline: 'Depósito de agua lleno — Aire Portátil detenido por seguridad',
      detail: `Shelly H&T: ${tC}°C • ${rh}% • VPD ${vpdLeaf} kPa (${mode === 'day' ? 'Día' : 'Noche'}). Vaciá el tanque para reanudar.`,
    });
    return;
  }

  const cfg = normalizeVpdConfig(autopilotCtrl.vpdConfig, DEFAULT_VPD_CONFIG);
  let guard = normalizeCompressorGuard(autopilotCtrl.compressorGuard);
  const persistGuard = (patch) => {
    guard = normalizeCompressorGuard({ ...guard, ...patch });
    writeAutopilotControl({ compressorGuard: guard });
  };
  const vMin = getProfileBound(activeProfile, mode, 'vpd', 'min') ?? (mode === 'day' ? 1.0 : 0.8);
  const vMax = getProfileBound(activeProfile, mode, 'vpd', 'max') ?? (mode === 'day' ? 1.35 : 1.05);
  const tMin = getProfileBound(activeProfile, mode, 'temperature', 'min') ?? (mode === 'day' ? 22 : 18);
  const tMax = getProfileBound(activeProfile, mode, 'temperature', 'max') ?? (mode === 'day' ? 27 : 22);
  const hMax = getProfileBound(activeProfile, mode, 'humidity', 'max') ?? (mode === 'day' ? 65 : 55);
  const hyst = cfg.hysteresisKpa;
  const minRestMs = Math.max(5, cfg.cooldownMinutes) * 60 * 1000;
  const minRunMs = Math.min(minRestMs, 8 * 60 * 1000);
  const cooldownMs = minRestMs;
  const dryAirResumeTemp = tMax >= tMin + 1.5 ? Math.min(tMax, Number((tMin + 2.0).toFixed(1))) : tMax;

  if (guard.dryAirLatch && (vpdLeaf <= vMax || tC >= dryAirResumeTemp)) {
    persistGuard({ dryAirLatch: false });
  }

  const eqState = store?.equipmentStates?.['Aire Portátil'];
  const currentPowerOn = tuyaRuntimeMeta.power !== null ? tuyaRuntimeMeta.power : eqState?.powerState === 'on';
  const currentMode = tuyaRuntimeMeta.activeMode || eqState?.activeMode || null;
  const currentTempSet = tuyaRuntimeMeta.tempSet;
  const currentWind = tuyaRuntimeMeta.windspeed || 'med';

  const vpdErr = vpdLeaf > vMax ? vpdLeaf - vMax : vpdLeaf < vMin ? vMin - vpdLeaf : 0;
  const tempErr = tC > tMax ? tC - tMax : tC < tMin ? tMin - tC : 0;
  const isQuietNight = Boolean(autopilotCtrl.nightQuietMode && mode === 'night');
  const desiredSleep = isQuietNight;
  let desiredWind = 'med';
  if (isQuietNight) {
    desiredWind = 'low';
  } else if (cfg.autoFanSpeed) {
    if (vpdErr >= 0.35 || tempErr >= 2.5) desiredWind = 'high';
    else if (vpdErr >= 0.15 || tempErr >= 1.2) desiredWind = 'med';
    else desiredWind = 'low';
  }
  const fanLabels = { low: 'Baja', med: 'Media', high: 'Alta' };
  const modeNote = `${mode === 'day' ? 'Día' : 'Noche'} • Obj VPD ${vMin}–${vMax} kPa • T° ${tMin}–${tMax}°C`;
  const quietSuffix = isQuietNight ? ' (Nocturno silencioso)' : '';

  const idleTarget = (status, headline, detail) => ({
    status,
    power: cfg.idleAction === 'fan_low',
    mode: cfg.idleAction === 'fan_low' ? 'wind' : undefined,
    windspeed: 'low',
    commandName: cfg.idleAction === 'fan_low' ? 'VPD Smart: Brisa Suave' : 'VPD Smart: Apagar',
    headline,
    detail: detail || `${modeNote} • Actual ${tC}°C / ${rh}% / VPD ${vpdLeaf} kPa`,
  });

  let target = null;

  if (tC >= tMax + 1.5 && cfg.allowCool) {
    target = {
      status: 'active',
      power: true,
      mode: 'cold',
      temp_set: 16,
      windspeed: desiredWind,
      commandName: `VPD Smart: Frío Protección (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
      headline: `Protección calor: enfriando (${tC}°C > máx ${tMax}°C • VPD ${vpdLeaf} kPa)`,
      detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
    };
  } else if (rh >= hMax + 10 && cfg.allowDry && tC > tMin + 0.5) {
    target = {
      status: 'active',
      power: true,
      mode: 'wet',
      windspeed: desiredWind,
      commandName: `VPD Smart: Deshumidificar Emergencia (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
      headline: `Humedad crítica (${rh}% > ${hMax}%) — Deshumidificando`,
      detail: `${modeNote} • VPD ${vpdLeaf} kPa • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
    };
  } else if (vpdLeaf > vMax) {
    if (tC <= tMin + 0.5) {
      if (!guard.dryAirLatch) persistGuard({ dryAirLatch: true });
      target = idleTarget(
        'dry_air_warning',
        `Aire seco con T° en mínimo (${tC}°C / ${rh}% → VPD ${vpdLeaf} kPa)`,
        `Enfriar bajaría la T° bajo el mínimo (${tMin}°C). Esperando T° ≥ ${dryAirResumeTemp}°C o humidificador.`
      );
    } else if (guard.dryAirLatch && tC < dryAirResumeTemp) {
      target = idleTarget(
        'dry_air_warning',
        `Aire seco en espera térmica (${tC}°C / ${rh}% → VPD ${vpdLeaf} kPa)`,
        `Protección anti-ciclaje activa: no reactivará Frío hasta ${dryAirResumeTemp}°C (o bajar VPD con humedad).`
      );
    } else if (cfg.allowCool) {
      target = {
        status: 'active',
        power: true,
        mode: 'cold',
        temp_set: 16,
        windspeed: desiredWind,
        commandName: `VPD Smart: Frío (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD alto (${vpdLeaf} > ${vMax} kPa) — Enfriando (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        detail: `${modeNote} • Actual ${tC}°C / ${rh}%`,
      };
    } else {
      target = idleTarget(
        'idle',
        `VPD alto (${vpdLeaf} > ${vMax} kPa) — Modo Frío desactivado`,
        `Activá "Enfriar" en el Piloto VPD para corregir VPD alto.`
      );
    }
  } else if (vpdLeaf < vMin) {
    if (tC < tMin && cfg.allowHeat) {
      target = {
        status: 'active',
        power: true,
        mode: 'hot',
        temp_set: 31,
        windspeed: desiredWind,
        commandName: `VPD Smart: Calor (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD bajo + T° fría (${vpdLeaf} kPa, ${tC}°C) — Calefaccionando`,
        detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (rh > hMax && cfg.allowDry) {
      target = {
        status: 'active',
        power: true,
        mode: 'wet',
        windspeed: desiredWind,
        commandName: `VPD Smart: Deshumidificar (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD bajo + Humedad alta (${rh}%, VPD ${vpdLeaf} kPa) — Deshumidificando`,
        detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (cfg.allowDry && tC >= tMin + 1.0) {
      target = {
        status: 'active',
        power: true,
        mode: 'wet',
        windspeed: desiredWind,
        commandName: `VPD Smart: Deshumidificar (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD bajo (${vpdLeaf} < ${vMin} kPa) — Deshumidificando`,
        detail: `${modeNote} • Actual ${tC}°C / ${rh}% • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (cfg.allowHeat && tC < tMax - 1.0) {
      target = {
        status: 'active',
        power: true,
        mode: 'hot',
        temp_set: 31,
        windspeed: desiredWind,
        commandName: `VPD Smart: Calor Suave (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD bajo (${vpdLeaf} < ${vMin} kPa) — Templando ambiente`,
        detail: `${modeNote} • Actual ${tC}°C / ${rh}% • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (cfg.allowDry) {
      target = {
        status: 'active',
        power: true,
        mode: 'wet',
        windspeed: desiredWind,
        commandName: `VPD Smart: Deshumidificar (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD bajo (${vpdLeaf} < ${vMin} kPa) — Deshumidificando`,
        detail: `${modeNote} • Actual ${tC}°C / ${rh}%`,
      };
    } else {
      target = idleTarget(
        'idle',
        `VPD bajo (${vpdLeaf} < ${vMin} kPa) — Sin modo activo`,
        `Activá Deshumidificar o Calefaccionar para corregir VPD bajo.`
      );
    }
  } else {
    // VPD dentro de rango óptimo: verificar límites de seguridad T° / HR y luego histéresis
    if (tC > tMax && cfg.allowCool) {
      target = {
        status: 'active',
        power: true,
        mode: 'cold',
        temp_set: 16,
        windspeed: desiredWind,
        commandName: `VPD Smart: Frío Límite T° (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD OK (${vpdLeaf} kPa) pero T° sobre máx (${tC}°C > ${tMax}°C) — Enfriando`,
        detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (tC < tMin && cfg.allowHeat) {
      target = {
        status: 'active',
        power: true,
        mode: 'hot',
        temp_set: 31,
        windspeed: desiredWind,
        commandName: `VPD Smart: Calor Límite T° (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD OK (${vpdLeaf} kPa) pero T° bajo mín (${tC}°C < ${tMin}°C) — Calefaccionando`,
        detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (rh > hMax && cfg.allowDry) {
      target = {
        status: 'active',
        power: true,
        mode: 'wet',
        windspeed: desiredWind,
        commandName: `VPD Smart: Deshumidificar Límite HR (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `VPD OK (${vpdLeaf} kPa) pero Humedad alta (${rh}% > ${hMax}%) — Deshumidificando`,
        detail: `${modeNote} • Turbina ${fanLabels[desiredWind]}${quietSuffix}`,
      };
    } else if (currentPowerOn && currentMode === 'cold' && cfg.allowCool && (vpdLeaf > vMax - hyst || tC > tMax - 0.3) && tC > tMin + 0.5) {
      target = {
        status: 'active',
        power: true,
        mode: 'cold',
        temp_set: 16,
        windspeed: desiredWind,
        commandName: `VPD Smart: Frío Histéresis (Turbina ${fanLabels[desiredWind]})${quietSuffix}`,
        headline: `Completando ciclo frío hasta estabilizar VPD (${vpdLeaf} kPa → ${(vMax - hyst).toFixed(2)})`,
        detail: `${modeNote} • Banda anti-cortociclo ±${hyst} kPa`,
      };
    } else if (currentPowerOn && currentMode === 'wet' && cfg.allowDry && (vpdLeaf < vMin + hyst || rh > hMax - 2) && vpdLeaf < vMax - hyst && tC > tMin + 0.5) {
      target = {
        status: 'active',
        power: true,
        mode: 'wet',
        windspeed: desiredWind,
        commandName: `VPD Smart: Deshumidificar Histéresis${quietSuffix}`,
        headline: `Completando deshumidificación hasta VPD ${(vMin + hyst).toFixed(2)} kPa (Actual ${vpdLeaf})`,
        detail: `${modeNote} • Banda anti-cortociclo ±${hyst} kPa`,
      };
    } else if (currentPowerOn && currentMode === 'hot' && cfg.allowHeat && (vpdLeaf < vMin + hyst || tC < tMin + 0.3) && tC < tMax - 0.5) {
      target = {
        status: 'active',
        power: true,
        mode: 'hot',
        temp_set: 31,
        windspeed: desiredWind,
        commandName: `VPD Smart: Calor Histéresis${quietSuffix}`,
        headline: `Completando templado hasta VPD ${(vMin + hyst).toFixed(2)} kPa (Actual ${vpdLeaf})`,
        detail: `${modeNote} • Banda anti-cortociclo ±${hyst} kPa`,
      };
    } else {
      target = idleTarget(
        'in_range',
        cfg.idleAction === 'fan_low'
          ? `VPD óptimo (${vpdLeaf} kPa) — Brisa suave (Ventilador Bajo)`
          : `VPD óptimo (${vpdLeaf} kPa) — Aire en reposo`,
        `${modeNote} • Actual ${tC}°C / ${rh}%`
      );
    }
  }

  const isCompressorMode = (m) => m === 'cold' || m === 'hot' || m === 'wet';
  const lastSwitch = equipmentLastAutoSwitch['Aire Portátil'] || 0;
  const persistedOffMs = guard.lastOffAt ? new Date(guard.lastOffAt).getTime() : 0;
  const persistedOnMs = guard.lastOnAt ? new Date(guard.lastOnAt).getTime() : 0;
  const lastOffMs = Math.max(persistedOffMs, !currentPowerOn && lastSwitch ? lastSwitch : 0);
  const lastOnMs = Math.max(persistedOnMs, currentPowerOn && lastSwitch ? lastSwitch : 0);
  const elapsedOff = lastOffMs > 0 ? now - lastOffMs : Number.POSITIVE_INFINITY;
  const elapsedOn = lastOnMs > 0 ? now - lastOnMs : Number.POSITIVE_INFINITY;
  const restRemMin = Math.max(1, Math.ceil((minRestMs - elapsedOff) / 60000));
  const runRemMin = Math.max(1, Math.ceil((minRunMs - elapsedOn) / 60000));

  const checkOfflineGuard = () => {
    if (tuyaRuntimeMeta.online !== false) return false;
    saveVpdDecision({
      status: 'offline',
      headline: `Aire Portátil OFFLINE en SmartLife — no se pudo ejecutar "${target.commandName}"`,
      detail: 'Verificá alimentación eléctrica o Wi-Fi del aire acondicionado portátil.',
    });
    const offlineElapsed = tuyaRuntimeMeta.offlineSince ? now - tuyaRuntimeMeta.offlineSince : 0;
    if (offlineElapsed > 15 * 60 * 1000 && now - lastOfflineAlertAt > 60 * 60 * 1000) {
      lastOfflineAlertAt = now;
      notifyClimateWhatsApp(`📡 *ALERTA CLIMA (VPD Smart)*: El piloto necesita ejecutar *${target.commandName}* (${tC}°C / ${rh}% / VPD ${vpdLeaf} kPa), pero el *Aire Portátil* figura *OFFLINE* en SmartLife hace más de 15 min.`);
    }
    return true;
  };

  if (!target.power) {
    if (!currentPowerOn) {
      saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
      return;
    }
    const emergencyStop =
      (currentMode === 'cold' && tC <= tMin - 1.0) ||
      (currentMode === 'hot' && tC >= tMax + 1.5);
    if (!emergencyStop && isCompressorMode(currentMode) && elapsedOn < minRunMs) {
      saveVpdDecision({
        status: 'cooldown',
        headline: `Completando marcha mínima del compresor — apagado en ${runRemMin} min`,
        detail: `${target.headline} • Evita ciclos cortos de marcha`,
      });
      return;
    }
    if (checkOfflineGuard()) return;

    try {
      tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
      await issueTuyaProperties({ Power: false }, TUYA_AC_DEVICE_ID);
      tuyaRuntimeMeta.power = false;
      equipmentLastAutoSwitch['Aire Portátil'] = now;
      persistGuard({
        lastOffAt: new Date(now).toISOString(),
        dryAirLatch: target.status === 'dry_air_warning' ? true : guard.dryAirLatch,
      });
      updateBroadlinkEquipmentState('Aire Portátil', {
        powerState: 'off',
        powerEffect: 'off',
        activeCommandId: null,
        activeCommandName: target.commandName,
        activeMode: currentMode,
        isSequence: false,
        steps: undefined,
        source: 'automation',
        ruleName: 'VPD Smart Autopilot',
      });
      await insertSupabase('climate_automation_logs', {
        event_description: `[VPD SMART] ${target.headline} (${activeProfile.name} ${mode === 'day' ? 'Día' : 'Noche'})`,
        triggered_value: vpdLeaf,
        mode,
        command_name: target.commandName,
      });
      saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
      console.log(`[VPD SMART] 🔴 Aire Portátil APAGADO | VPD=${vpdLeaf} (${vMin}-${vMax}) | T=${tC}°C | HR=${rh}%`);
    } catch (e) {
      console.error('[VPD SMART] ❌ Error apagando Aire Portátil:', e.message);
      saveVpdDecision({
        status: 'offline',
        headline: `Error enviando apagado Tuya: ${e.message}`,
        detail: 'Se reintentará automáticamente en el próximo ciclo.',
      });
    }
    return;
  }

  const desiredSwing = Boolean(cfg.swingHorizontal);
  const desiredTemp = target.mode === 'cold' || target.mode === 'hot' ? target.temp_set : undefined;
  const powerDiff = !currentPowerOn;
  const modeDiff = currentMode !== target.mode;
  const tempDiff = desiredTemp !== undefined && currentTempSet !== desiredTemp;
  const windDiff = currentWind !== target.windspeed;
  const sleepDiff = tuyaRuntimeMeta.sleepingMode !== null && tuyaRuntimeMeta.sleepingMode !== desiredSleep;
  const swingDiff = tuyaRuntimeMeta.windshakeH !== null && tuyaRuntimeMeta.windshakeH !== desiredSwing;
  const comfortDiff = windDiff || sleepDiff || swingDiff;

  if (!powerDiff && !modeDiff && !tempDiff && !comfortDiff) {
    saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
    return;
  }

  // Ajuste liviano solo de turbina/sleep/oscilación (no reinicia cooldown de compresor)
  if (!powerDiff && !modeDiff && !tempDiff && comfortDiff) {
    if (now - lastVpdFanAdjustAt < 3 * 60 * 1000) {
      saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
      return;
    }
    if (checkOfflineGuard()) return;
    const comfortProps = {};
    if (windDiff) comfortProps.windspeed = target.windspeed;
    if (sleepDiff) comfortProps.Sleeping_mode = desiredSleep;
    if (swingDiff) comfortProps.windshakeH = desiredSwing;

    try {
      tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
      await issueTuyaProperties(comfortProps, TUYA_AC_DEVICE_ID);
      lastVpdFanAdjustAt = now;
      tuyaRuntimeMeta.windspeed = target.windspeed;
      tuyaRuntimeMeta.sleepingMode = desiredSleep;
      tuyaRuntimeMeta.windshakeH = desiredSwing;
      updateBroadlinkEquipmentState('Aire Portátil', {
        powerState: 'on',
        powerEffect: 'on',
        activeCommandId: null,
        activeCommandName: target.commandName,
        activeMode: target.mode,
        isSequence: false,
        steps: undefined,
        source: 'automation',
        ruleName: 'VPD Smart Autopilot',
      });
      await insertSupabase('climate_automation_logs', {
        event_description: `[VPD SMART] Ajuste confort (${Object.keys(comfortProps).join(', ')}) -> ${target.headline}`,
        triggered_value: vpdLeaf,
        mode,
        command_name: target.commandName,
      });
      saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
      console.log(`[VPD SMART] 💨 Ajuste turbina/confort sin reiniciar compresor:`, comfortProps);
    } catch (e) {
      console.error('[VPD SMART] ❌ Error ajustando confort:', e.message);
      saveVpdDecision({
        status: 'offline',
        headline: `Error ajustando turbina/confort: ${e.message}`,
        detail: 'Se reintentará automáticamente.',
      });
    }
    return;
  }

  const stoppingCompressorIntoFan = currentPowerOn && isCompressorMode(currentMode) && target.mode === 'wind';
  const isOppositeCycle =
    currentPowerOn &&
    ((currentMode === 'hot' && (target.mode === 'cold' || target.mode === 'wet')) ||
      ((currentMode === 'cold' || currentMode === 'wet') && target.mode === 'hot'));

  if (isOppositeCycle) {
    if (elapsedOn < minRunMs) {
      saveVpdDecision({
        status: 'cooldown',
        headline: `Protección compresor — cambio de ciclo en ${runRemMin} min`,
        detail: `Pendiente: ${target.headline} (completando marcha mínima)`,
      });
      return;
    }
    if (checkOfflineGuard()) return;
    try {
      tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
      await issueTuyaProperties({ Power: false }, TUYA_AC_DEVICE_ID);
      tuyaRuntimeMeta.power = false;
      equipmentLastAutoSwitch['Aire Portátil'] = now;
      persistGuard({ lastOffAt: new Date(now).toISOString() });
      updateBroadlinkEquipmentState('Aire Portátil', {
        powerState: 'off',
        powerEffect: 'off',
        activeCommandId: null,
        activeCommandName: `Pausa seguridad (${currentMode} → ${target.mode})`,
        activeMode: currentMode,
        isSequence: false,
        steps: undefined,
        source: 'automation',
        ruleName: 'VPD Smart Autopilot',
      });
      await insertSupabase('climate_automation_logs', {
        event_description: `[VPD SMART] Pausa de seguridad antes de invertir ciclo (${currentMode} → ${target.mode})`,
        triggered_value: vpdLeaf,
        mode,
        command_name: 'VPD Smart: Apagar',
      });
      saveVpdDecision({
        status: 'cooldown',
        headline: `Pausa obligatoria antes de invertir ${currentMode} → ${target.mode} (reposo ${cfg.cooldownMinutes} min)`,
        detail: `Despresurizando compresor antes de cambiar al ciclo opuesto.`,
      });
      console.log(`[VPD SMART] 🛡️ Pausa de seguridad antes de invertir ciclo: ${currentMode} -> ${target.mode}`);
    } catch (e) {
      console.error('[VPD SMART] ❌ Error en pausa de inversión de ciclo:', e.message);
      saveVpdDecision({
        status: 'offline',
        headline: `Error pausando inversión de ciclo: ${e.message}`,
        detail: 'Se reintentará automáticamente.',
      });
    }
    return;
  }

  if (stoppingCompressorIntoFan) {
    const emergencyStop =
      (currentMode === 'cold' && tC <= tMin - 1.0) ||
      (currentMode === 'hot' && tC >= tMax + 1.5);
    if (!emergencyStop && elapsedOn < minRunMs) {
      saveVpdDecision({
        status: 'cooldown',
        headline: `Completando marcha mínima del compresor — brisa en ${runRemMin} min`,
        detail: `${target.headline} • Evita ciclos cortos`,
      });
      return;
    }
  }

  const startingCompressor = isCompressorMode(target.mode) && (!currentPowerOn || currentMode === 'wind');
  if (startingCompressor) {
    if (elapsedOff < minRestMs) {
      saveVpdDecision({
        status: 'cooldown',
        headline: `Reposo de compresor activo — re-arranque en ${restRemMin} min`,
        detail: `Pendiente: ${target.headline} (Reposo mín. ${cfg.cooldownMinutes} min)`,
      });
      return;
    }
    const recentStartsMs = guard.recentStarts
      .map(s => new Date(s).getTime())
      .filter(ms => Number.isFinite(ms) && now - ms < 3600000)
      .sort((a, b) => a - b);
    const isSevereThermalEmergency = target.mode === 'cold' && tC >= tMax + 2.5;
    if (recentStartsMs.length >= 3 && !isSevereThermalEmergency) {
      const nextSlotMin = Math.max(1, Math.ceil((recentStartsMs[0] + 3600000 - now) / 60000));
      saveVpdDecision({
        status: 'cooldown',
        headline: `Límite de protección: máx. 3 arranques/hora (próximo en ${nextSlotMin} min)`,
        detail: `Pendiente: ${target.headline}`,
      });
      return;
    }
  } else if (!stoppingCompressorIntoFan && (modeDiff || tempDiff) && isCompressorMode(currentMode) && elapsedOn < minRunMs) {
    saveVpdDecision({
      status: 'cooldown',
      headline: `Protección compresor — ajuste en ${runRemMin} min`,
      detail: `Pendiente: ${target.headline}`,
    });
    return;
  }

  if (checkOfflineGuard()) return;

  const tuyaProps = {
    Power: true,
    mode: target.mode,
    windspeed: target.windspeed,
    Sleeping_mode: desiredSleep,
    windshakeH: desiredSwing,
  };
  if (desiredTemp !== undefined) tuyaProps.temp_set = desiredTemp;

  try {
    tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
    await issueTuyaProperties(tuyaProps, TUYA_AC_DEVICE_ID);
    equipmentLastAutoSwitch['Aire Portátil'] = now;
    lastVpdFanAdjustAt = now;
    tuyaRuntimeMeta.power = true;
    tuyaRuntimeMeta.activeMode = target.mode;
    if (desiredTemp !== undefined) tuyaRuntimeMeta.tempSet = desiredTemp;
    tuyaRuntimeMeta.windspeed = target.windspeed;
    tuyaRuntimeMeta.sleepingMode = desiredSleep;
    tuyaRuntimeMeta.windshakeH = desiredSwing;

    if (startingCompressor) {
      const nowIso = new Date(now).toISOString();
      const updatedStarts = guard.recentStarts
        .filter(s => {
          const ms = new Date(s).getTime();
          return Number.isFinite(ms) && now - ms < 3600000;
        })
        .concat([nowIso])
        .slice(-10);
      persistGuard({ lastOnAt: nowIso, recentStarts: updatedStarts });
    } else if (stoppingCompressorIntoFan) {
      persistGuard({
        lastOffAt: new Date(now).toISOString(),
        dryAirLatch: target.status === 'dry_air_warning' ? true : guard.dryAirLatch,
      });
    }

    updateBroadlinkEquipmentState('Aire Portátil', {
      powerState: 'on',
      powerEffect: 'on',
      activeCommandId: null,
      activeCommandName: target.commandName,
      activeMode: target.mode,
      isSequence: false,
      steps: undefined,
      source: 'automation',
      ruleName: 'VPD Smart Autopilot',
    });
    await insertSupabase('climate_automation_logs', {
      event_description: `[VPD SMART] ${target.headline} (${activeProfile.name} ${mode === 'day' ? 'Día' : 'Noche'})`,
      triggered_value: vpdLeaf,
      mode,
      command_name: target.commandName,
    });
    saveVpdDecision({ status: target.status, headline: target.headline, detail: target.detail });
    console.log(`[VPD SMART] 🟢 Comando Tuya ejecutado: ${target.commandName} | VPD=${vpdLeaf} (${vMin}-${vMax}) | T=${tC}°C | HR=${rh}%`);
  } catch (e) {
    console.error(`[VPD SMART] ❌ Error ejecutando "${target.commandName}":`, e.message);
    equipmentLastAutoSwitch['Aire Portátil'] = now - cooldownMs + 60000;
    saveVpdDecision({
      status: 'offline',
      headline: `Error ejecutando "${target.commandName}": ${e.message}`,
      detail: 'Se reintentará automáticamente en 60s.',
    });
  }
}

async function evaluateClimateAutomation(tC, rh, vpdLeaf, options = {}) {
  const now = Date.now();
  if (!options.forceEval && now - lastAutomationEval < 10000) return; // Debounce mínimo 10s
  lastAutomationEval = now;

  try {
    const autopilotCtrl = readAutopilotControl();
    const pauseUntilMs = autopilotCtrl.pauseUntil ? new Date(autopilotCtrl.pauseUntil).getTime() : 0;
    const isTuyaHeld =
      autopilotCtrl.masterMode === 'manual' ||
      (autopilotCtrl.masterMode === 'paused' && pauseUntilMs > now);

    const { data: profiles } = await getSupabase('climate_profiles');
    const activeProfile = profiles?.find(p => p.is_active);
    if (!activeProfile) return;

    const { data: rules } = await getSupabase('climate_automation_rules');
    const activeRules = (rules?.filter(r => r.is_active) || []).sort((a, b) => {
      const pA = Number.isFinite(Number(a.priority)) ? Number(a.priority) : 10;
      const pB = Number.isFinite(Number(b.priority)) ? Number(b.priority) : 10;
      if (pA !== pB) return pA - pB;
      return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
    });

    const { data: commands } = await getSupabase('broadlink_commands');

    const mode = isLightOn ? 'day' : 'night';
    const store = readBroadlinkEquipmentStore();
    const triggeredEquipments = new Set();
    const shellyIso = lastShellyTelemetryAt ? new Date(lastShellyTelemetryAt).toISOString() : null;

    if (isTuyaHeld) {
      const remMin = autopilotCtrl.masterMode === 'paused' && pauseUntilMs > now
        ? Math.max(1, Math.ceil((pauseUntilMs - now) / 60000))
        : 0;
      writeAutopilotControl({
        lastDecision: {
          status: autopilotCtrl.masterMode === 'manual' ? 'manual' : 'paused',
          headline:
            autopilotCtrl.masterMode === 'manual'
              ? 'Modo MANUAL activo — el piloto automático no interviene'
              : autopilotCtrl.pauseReason === 'manual_override'
              ? `Respeto de intervención manual (retoma en ${remMin} min)`
              : `Piloto automático en PAUSA (retoma en ${remMin} min)`,
          detail: `Shelly H&T: ${tC}°C • ${rh}% • VPD ${vpdLeaf} kPa (${mode === 'day' ? 'Día' : 'Noche'})`,
          photoperiod: mode,
          tC,
          rh,
          vpd: vpdLeaf,
          deviceOnline: tuyaRuntimeMeta.online,
          waterFull: tuyaRuntimeMeta.waterFull,
          lastShellyAt: shellyIso,
          evaluatedAt: new Date(now).toISOString(),
        },
      });
    }

    if (!isTuyaHeld && autopilotCtrl.strategy === 'vpd_smart') {
      await evaluateVpdSmartAutopilot(tC, rh, vpdLeaf, activeProfile, mode, autopilotCtrl, store, now);
    }

    if (activeRules.length === 0) {
      if (!isTuyaHeld && autopilotCtrl.strategy !== 'vpd_smart') {
        writeAutopilotControl({
          lastDecision: {
            status: 'idle',
            headline: 'Sin reglas activas — activá un modo en el Piloto Automático',
            detail: `Shelly H&T: ${tC}°C • ${rh}% • VPD ${vpdLeaf} kPa`,
            photoperiod: mode,
            tC,
            rh,
            vpd: vpdLeaf,
            deviceOnline: tuyaRuntimeMeta.online,
            waterFull: tuyaRuntimeMeta.waterFull,
            lastShellyAt: shellyIso,
            evaluatedAt: new Date(now).toISOString(),
          },
        });
      }
      return;
    }

    let tuyaDecision = null;

    for (const rule of activeRules) {
      if (rule.mode !== 'both' && rule.mode !== mode) continue;

      const matchedCmd = commands?.find(c => c.id === rule.command_id);
      if (!matchedCmd) continue;

      const { equipment, powerEffect } = parseBroadlinkCommandMeta(matchedCmd);
      const isTuyaTarget = equipment === 'Aire Portátil' || matchedCmd.hex_code?.startsWith('TUYA:');

      if (isTuyaTarget && (isTuyaHeld || autopilotCtrl.strategy === 'vpd_smart')) {
        continue;
      }

      // Máximo 1 regla ganadora por equipo por ciclo de evaluación (respeta prioridad P1..Pn)
      if (triggeredEquipments.has(equipment)) continue;

      // Acción efectiva sobre el equipo
      const effectiveAction =
        rule.action_type === 'deactivate'
          ? 'deactivate'
          : rule.action_type === 'activate'
          ? 'activate'
          : powerEffect === 'off'
          ? 'deactivate'
          : 'activate';

      const eqState = store.equipmentStates[equipment];
      const currentEquipmentMode =
        eqState?.activeMode ||
        (eqState?.activeCommandName?.toLowerCase().includes('calor')
          ? 'hot'
          : eqState?.activeCommandName?.toLowerCase().includes('deshum')
          ? 'wet'
          : eqState?.activeCommandName?.toLowerCase().includes('frío')
          ? 'cold'
          : null);

      const hasActiveHumidityRule = activeRules.some(ar => {
        if (!ar.is_active || (ar.mode !== 'both' && ar.mode !== mode)) return false;
        if (ar.target_parameter !== 'humidity') return false;
        const c = commands?.find(x => x.id === ar.command_id);
        return c ? parseBroadlinkCommandMeta(c).equipment === equipment : false;
      });

      // Evaluar condición primaria primero para informar decisiones exactas aunque esté en cooldown
      const primary = evaluateSingleCondition(
        rule.target_parameter,
        rule.condition,
        rule.threshold_source || 'manual',
        rule.threshold_value,
        rule.hysteresis,
        activeProfile,
        mode,
        tC,
        rh,
        vpdLeaf,
        { hasActiveHumidityRule, currentEquipmentMode }
      );
      if (!primary.met) continue;

      // Evaluar condición secundaria combinada (Y / AND) si está configurada
      let secondaryLabel = '';
      if (rule.secondary_parameter && rule.secondary_condition) {
        const secondary = evaluateSingleCondition(
          rule.secondary_parameter,
          rule.secondary_condition,
          rule.secondary_threshold_source || 'profile_min',
          rule.secondary_threshold_value,
          0,
          activeProfile,
          mode,
          tC,
          rh,
          vpdLeaf
        );
        if (!secondary.met) continue;
        secondaryLabel = ` Y ${secondary.label}`;
      }

      // Protección Anti-Doble Disparo con Gemelo Digital
      if (effectiveAction === 'deactivate' && (!eqState || eqState.powerState === 'off')) {
        continue; // Ya está apagado
      }
      if (effectiveAction === 'activate') {
        if (eqState && eqState.powerState === 'on' && eqState.activeCommandId === matchedCmd.id) {
          if (isTuyaTarget && !tuyaDecision) {
            tuyaDecision = {
              status: 'active',
              headline: `Operando en "${matchedCmd.name}" (${primary.label})`,
              detail: 'Cortará automáticamente cuando el Shelly H&T vuelva al rango de Consigna.',
            };
          }
          continue; // Ya está encendido con este mismo comando/modo
        }
        if (powerEffect === 'toggle' && eqState && eqState.powerState === 'on') {
          continue; // Evitar mandar un toggle On/Off que apagaría un equipo ya encendido
        }
      }

      // Protección de compresor (Cooldown a nivel de Regla + a nivel de Equipo)
      const lastRuleTrigger = ruleCooldowns[rule.id] || (rule.last_triggered_at ? new Date(rule.last_triggered_at).getTime() : 0);
      const lastEquipTrigger = equipmentLastAutoSwitch[equipment] || 0;
      const cooldownMs = (rule.cooldown_minutes || 10) * 60 * 1000;
      const elapsedSinceLast = now - Math.max(lastRuleTrigger, lastEquipTrigger);
      if (elapsedSinceLast < cooldownMs) {
        const remainingSec = Math.max(1, Math.ceil((cooldownMs - elapsedSinceLast) / 1000));
        if (isTuyaTarget && !tuyaDecision) {
          const mins = Math.floor(remainingSec / 60);
          const secs = remainingSec % 60;
          tuyaDecision = {
            status: 'cooldown',
            cooldownRemainingSec: remainingSec,
            headline: `Esperando protección de compresor (${mins}m ${secs}s restantes)`,
            detail: `Listo para ejecutar "${rule.name}" apenas termine la pausa de seguridad.`,
          };
        }
        continue;
      }

      // Guardia OFFLINE antes de enviar orden a Tuya Cloud
      if (matchedCmd.hex_code?.startsWith('TUYA:') && tuyaRuntimeMeta.online === false) {
        if (!tuyaDecision) {
          tuyaDecision = {
            status: 'offline',
            headline: `Aire Portátil OFFLINE en SmartLife — no se pudo ejecutar "${rule.name}"`,
            detail: 'Verificá alimentación eléctrica o Wi-Fi del aire acondicionado portátil.',
          };
        }
        const offlineElapsed = tuyaRuntimeMeta.offlineSince ? now - tuyaRuntimeMeta.offlineSince : 0;
        if (offlineElapsed > 15 * 60 * 1000 && now - lastOfflineAlertAt > 60 * 60 * 1000) {
          lastOfflineAlertAt = now;
          notifyClimateWhatsApp(`📡 *ALERTA CLIMA*: El piloto necesita activar *${rule.name}* (${tC}°C / ${rh}%), pero el *Aire Portátil* figura *OFFLINE* en SmartLife hace más de 15 min.`);
        }
        continue;
      }

      const targetPowerState = effectiveAction === 'deactivate' ? 'off' : 'on';
      const rulePrio = Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : 10;
      console.log(`[CLIMA AUTO] 🚨 Disparando [P${rulePrio}] ${rule.name} -> Equipo: ${equipment} (${targetPowerState.toUpperCase()}) | Perfil: ${activeProfile.name} (${mode}) | ${primary.label}${secondaryLabel} -> Comando: ${matchedCmd.name}`);

      ruleCooldowns[rule.id] = now;
      equipmentLastAutoSwitch[equipment] = now;
      triggeredEquipments.add(equipment);

      if (matchedCmd.hex_code.startsWith('MACRO:')) {
        try {
          const seq = JSON.parse(matchedCmd.hex_code.replace('MACRO:', ''));
          const singleCmds = (commands || []).filter(c => c.hex_code && !c.hex_code.startsWith('MACRO:'));
          const stepNames = seq.map((hex, idx) => {
            const found = singleCmds.find(c => c.hex_code === hex);
            return found ? found.name : `Paso ${idx + 1}`;
          });
          const startedAt = new Date().toISOString();

          for (let i = 0; i < seq.length; i++) {
            updateBroadlinkEquipmentState(null, null, {
              commandId: matchedCmd.id,
              commandName: matchedCmd.name,
              equipment,
              currentStep: i + 1,
              totalSteps: seq.length,
              currentStepName: stepNames[i],
              startedAt
            });
            client.publish('cultivo/broadlink/command', JSON.stringify({ code: seq[i], name: `${matchedCmd.name} (Paso ${i+1})` }));
            if (i < seq.length - 1) await new Promise(r => setTimeout(r, 3000));
          }

          updateBroadlinkEquipmentState(
            equipment,
            {
              powerState: targetPowerState,
              powerEffect,
              activeCommandId: matchedCmd.id,
              activeCommandName: matchedCmd.name,
              isSequence: true,
              steps: stepNames,
              source: 'automation',
              ruleName: rule.name
            },
            null
          );
        } catch (e) {
          updateBroadlinkEquipmentState(null, null, null);
          console.error("[CLIMA AUTO] Error ejecutando macro:", e);
        }
      } else if (matchedCmd.hex_code.startsWith('TUYA:')) {
        try {
          let tuyaProps = JSON.parse(matchedCmd.hex_code.slice(5));
          let quietNote = '';
          if (autopilotCtrl.nightQuietMode && mode === 'night' && tuyaProps.Power !== false) {
            tuyaProps = { ...tuyaProps, windspeed: 'low', Sleeping_mode: true };
            quietNote = ' (Nocturno silencioso)';
          }
          let targetDeviceId = TUYA_AC_DEVICE_ID;
          if (typeof matchedCmd.device_ip === 'string' && matchedCmd.device_ip.trim().startsWith('{')) {
            try {
              const metaIp = JSON.parse(matchedCmd.device_ip).ip;
              if (typeof metaIp === 'string' && metaIp.startsWith('tuya:')) {
                targetDeviceId = metaIp.slice(5);
              }
            } catch (e) {}
          }
          tuyaRuntimeMeta.lastAutoCommandAt = Date.now();
          await issueTuyaProperties(tuyaProps, targetDeviceId);
          updateBroadlinkEquipmentState(
            equipment,
            {
              powerState: targetPowerState,
              powerEffect,
              activeCommandId: matchedCmd.id,
              activeCommandName: matchedCmd.name + quietNote,
              activeMode: tuyaProps.Power === false ? (tuyaRuntimeMeta.activeMode || null) : (tuyaProps.mode || null),
              isSequence: false,
              steps: undefined,
              source: 'automation',
              ruleName: rule.name
            }
          );
          tuyaDecision = {
            status: targetPowerState === 'off' ? 'in_range' : 'active',
            headline: `Regla disparada: ${rule.name}${quietNote}`,
            detail: `${primary.label}${secondaryLabel}`,
          };
          console.log(`[TUYA AC] ✅ Escena Wi-Fi "${matchedCmd.name}${quietNote}" enviada a ${targetDeviceId}.`);
        } catch (e) {
          console.error(`[TUYA AC] ❌ Error ejecutando escena "${matchedCmd.name}":`, e.message);
          tuyaDecision = {
            status: 'offline',
            headline: `Error enviando "${matchedCmd.name}": ${e.message}`,
            detail: 'Se reintentará automáticamente en 60s.',
          };
          // Permitir reintento tras 60s en lugar de bloquear todo el cooldown si Tuya tuvo un fallo transitorio
          ruleCooldowns[rule.id] = now - cooldownMs + 60000;
          equipmentLastAutoSwitch[equipment] = now - cooldownMs + 60000;
          continue;
        }
      } else {
        client.publish('cultivo/broadlink/command', JSON.stringify({ code: matchedCmd.hex_code, name: matchedCmd.name }));
        updateBroadlinkEquipmentState(
          equipment,
          {
            powerState: targetPowerState,
            powerEffect,
            activeCommandId: matchedCmd.id,
            activeCommandName: matchedCmd.name,
            isSequence: false,
            steps: undefined,
            source: 'automation',
            ruleName: rule.name
          }
        );
      }

      await insertSupabase('climate_automation_logs', {
        rule_id: rule.id,
        event_description: `[P${rulePrio}] ${rule.name} (${activeProfile.name}): ${primary.label}${secondaryLabel}`,
        triggered_value: primary.measuredValue,
        mode: mode,
        command_name: matchedCmd.name
      });

      await fetch(`${SUPABASE_URL}/rest/v1/climate_automation_rules?id=eq.${rule.id}`, {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ last_triggered_at: new Date().toISOString() })
      });
    }

    if (!isTuyaHeld && autopilotCtrl.strategy !== 'vpd_smart') {
      if (!tuyaDecision) {
        const acState = readBroadlinkEquipmentStore().equipmentStates['Aire Portátil'];
        if (acState?.powerState === 'on') {
          tuyaDecision = {
            status: 'active',
            headline: `Aire encendido (${acState.activeCommandName || 'activo'}) — esperando retorno a Consigna`,
            detail: `Shelly H&T: ${tC}°C • ${rh}% • VPD ${vpdLeaf} kPa (${mode === 'day' ? 'Día' : 'Noche'})`,
          };
        } else {
          const tMin = getProfileBound(activeProfile, mode, 'temperature', 'min');
          const tMax = getProfileBound(activeProfile, mode, 'temperature', 'max');
          const hMax = getProfileBound(activeProfile, mode, 'humidity', 'max');
          const isOutOfRange =
            (tMax !== null && tC > tMax) || (tMin !== null && tC < tMin) || (hMax !== null && rh > hMax);
          tuyaDecision = {
            status: isOutOfRange ? 'idle' : 'in_range',
            headline: isOutOfRange
              ? 'Fuera de Consigna, pero la regla correspondiente está pausada'
              : `Clima dentro de Consigna (${mode === 'day' ? 'Día' : 'Noche'}) — Aire en reposo`,
            detail: `Shelly H&T: ${tC}°C • ${rh}% • VPD ${vpdLeaf} kPa`,
          };
        }
      }

      writeAutopilotControl({
        lastDecision: {
          ...tuyaDecision,
          photoperiod: mode,
          tC,
          rh,
          vpd: vpdLeaf,
          deviceOnline: tuyaRuntimeMeta.online,
          waterFull: tuyaRuntimeMeta.waterFull,
          lastShellyAt: shellyIso,
          evaluatedAt: new Date().toISOString(),
        },
      });
    }
  } catch (e) {
    console.error("[CLIMA AUTO] Error en motor de automatización:", e.message);
  }
}

async function notifyWhatsApp(deviceId, eventStr, state = null) {
  try {
    const deviceName = deviceNames[deviceId] || deviceId;
    const statusEmoji = eventStr.toLowerCase() === 'on' ? '🟢' : '🔴';
    const statusText = eventStr.toLowerCase() === 'on' ? 'ENCENDIDO' : 'APAGADO';
    let message = `${statusEmoji} El dispositivo *${deviceName}* se ha ${statusText}.`;

    let nextEpoch = null;
    if (state && state.timer_duration && state.timer_started_at) {
        nextEpoch = state.timer_started_at + state.timer_duration;
    } else if (scriptTimers[deviceId]) {
        nextEpoch = scriptTimers[deviceId];
    }

    if (nextEpoch) {
        const date = new Date(nextEpoch * 1000);
        const timeStr = new Intl.DateTimeFormat('es-AR', {
            hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires'
        }).format(date);
        const nextAction = eventStr.toLowerCase() === 'on' ? 'apagar' : 'encender';
        message += `\n⏰ Se va a volver a ${nextAction} automáticamente a las ${timeStr} hs.`;
    }
    
    console.log("[WA] Enviando:", message);
    
    if (typeof fetch === "undefined") {
      const http = require('http');
      const data = JSON.stringify({ phone: '5491156548820@c.us', message: message });
      const options = { hostname: '127.0.0.1', port: 5007, path: '/send-message', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } };
      const req = http.request(options, res => { console.log("[WA] HTTP Status:", res.statusCode); });
      req.on('error', e => console.error("[WA] HTTP Error:", e));
      req.write(data); req.end();
    } else {
      const response = await fetch('http://127.0.0.1:5007/send-message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5491156548820@c.us', message: message })
      });
      if (!response.ok) console.error("[WA] Server respondió status:", response.status);
      else console.log("[WA] Notificación enviada con éxito");
    }
  } catch (err) { console.error("[WA] Error enviando:", err.message); }
}

client.on('connect', () => {
  console.log("Conectado al Broker MQTT de Contabo!");
  client.subscribe('+/events/rpc', (err) => {
    if (!err) console.log("Suscrito a eventos de Shelly.");
    else console.error("Error al suscribir:", err);
  });
  client.subscribe('cultivo/script_timers');
  client.subscribe('logger_rpc/rpc', (err) => {
    if (!err) console.log("Suscrito a logger_rpc/rpc");
  });
  client.subscribe('cultivo/soil/esp32/#', (err) => {
    if (!err) console.log("Suscrito a topics ESP32.");
  });
  client.subscribe('cultivo/electrophysiology/esp32/#', (err) => {
    if (!err) console.log("Suscrito a topics Electrofisiologia ESP32.");
  });
  client.subscribe('cultivo/broadlink/#', (err) => {
    if (!err) console.log("Suscrito a topics Broadlink RM4.");
  });
  client.subscribe(['cultivo/camera/heartbeat', 'cultivo/camera/events', 'cultivo/camera/commands'], (err) => {
    if (!err) console.log("Suscrito a topics Cámara Cenital (heartbeat, events, commands).");
  });
  client.subscribe(['+/status/temperature:0', '+/status/humidity:0', 'cultivo/climate/manual_telemetry', 'cultivo/climate/photoperiod_recheck'], (err) => {
    if (!err) console.log("Suscrito a status incremental Shelly H&T, telemetría manual y recheck fotoperiodo.");
  });

  pollAllShellySwitches();
  if (shellyPollTimer) clearInterval(shellyPollTimer);
  shellyPollTimer = setInterval(() => pollAllShellySwitches(), 60000);
});

client.on('error', (err) => console.error("MQTT Error:", err));
client.on('offline', () => console.log("MQTT Offline"));

let lastBroadlinkHealTime = 0;
const shellyHtCache = {};

async function persistAndEvaluateTelemetry(deviceId, tC, rh, sourceLabel = 'shelly_mqtt') {
  lastShellyTelemetryAt = Date.now();
  const leafTemp = tC - 1.5;
  const svpLeaf = 0.61078 * Math.exp((17.27 * leafTemp) / (leafTemp + 237.3));
  const svpAir = 0.61078 * Math.exp((17.27 * tC) / (tC + 237.3));
  const avpAir = svpAir * (rh / 100);
  const vpdLeaf_kpa = Number((svpLeaf - avpAir).toFixed(2));
  const vpdAmbient_kpa = Number((svpAir - avpAir).toFixed(2));

  lastKnownTC = tC;
  lastKnownRH = rh;
  lastKnownVPD = vpdLeaf_kpa;

  console.log(`[${new Date().toISOString()}] Telemetría detectada (${sourceLabel}): ${deviceId} -> T:${tC}°C H:${rh}% [VPD:${vpdLeaf_kpa}]`);

  if (sourceLabel !== 'manual') {
    const { data: sensors } = await getSupabase('core_sensors');
    if (sensors) {
      const matchedSensor = sensors.find(s => s.name && s.name.includes(deviceId));
      if (matchedSensor) {
        const { error } = await insertSupabase('daily_telemetry', {
          sensor_id: matchedSensor.id,
          room_id: matchedSensor.room_id,
          temperature_c: tC,
          humidity_percent: rh,
          vpd_kpa: vpdLeaf_kpa,
          vpd_ambient_kpa: vpdAmbient_kpa,
          vpd_leaf_kpa: vpdLeaf_kpa
        });
        if (error) console.error("Error guardando telemetría:", error.message);
        else console.log(`[OK] Telemetría guardada para sensor ${matchedSensor.name} [VPD: ${vpdLeaf_kpa}]`);
      } else {
        console.log(`[Warn] No hay sensor en BD mapeado a (${deviceId}). Usando ID como nombre.`);
      }
    }
  }

  await evaluateClimateAutomation(tC, rh, vpdLeaf_kpa, { forceEval: sourceLabel === 'manual' });
}

function queueShellyHtReading(deviceId, partialTC, partialRH) {
  const entry = shellyHtCache[deviceId] || {
    tC: lastKnownTC,
    rh: lastKnownRH,
    timer: null,
    lastSavedAt: 0
  };
  if (typeof partialTC === 'number') entry.tC = partialTC;
  if (typeof partialRH === 'number') entry.rh = partialRH;
  shellyHtCache[deviceId] = entry;

  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(async () => {
    entry.timer = null;
    if (typeof entry.tC === 'number' && typeof entry.rh === 'number') {
      const now = Date.now();
      if (now - (entry.lastSavedAt || 0) >= 15000) {
        entry.lastSavedAt = now;
        await persistAndEvaluateTelemetry(deviceId, entry.tC, entry.rh, 'shelly_mqtt');
      }
    }
  }, 2000);
}

client.on('message', async (topic, message) => {
  try {
    const msgStr = message.toString();
    const payload = JSON.parse(msgStr);

    if (topic === 'cultivo/climate/manual_telemetry') {
        const tC = Number(payload.temperature_c);
        const rh = Number(payload.humidity_percent);
        if (Number.isFinite(tC) && Number.isFinite(rh)) {
            const leafTemp = tC - 1.5;
            const svpLeaf = 0.61078 * Math.exp((17.27 * leafTemp) / (leafTemp + 237.3));
            const svpAir = 0.61078 * Math.exp((17.27 * tC) / (tC + 237.3));
            const avpAir = svpAir * (rh / 100);
            const vpdLeaf_kpa = Number((svpLeaf - avpAir).toFixed(2));
            lastKnownTC = tC;
            lastKnownRH = rh;
            lastKnownVPD = vpdLeaf_kpa;
            lastShellyTelemetryAt = Date.now();
            console.log(`[CLIMA MANUAL] 🎛️ Telemetría manual inyectada -> T:${tC}°C H:${rh}% VPD:${vpdLeaf_kpa} -> Evaluando reglas...`);
            await evaluateClimateAutomation(tC, rh, vpdLeaf_kpa, { forceEval: true });
        }
        return;
    }

    if (topic.endsWith('/status/temperature:0')) {
        const deviceId = topic.split('/')[0];
        if (deviceId.startsWith('shelly') && typeof payload.tC === 'number') {
            queueShellyHtReading(deviceId, payload.tC, undefined);
        }
        return;
    }

    if (topic.endsWith('/status/humidity:0')) {
        const deviceId = topic.split('/')[0];
        if (deviceId.startsWith('shelly') && typeof payload.rh === 'number') {
            queueShellyHtReading(deviceId, undefined, payload.rh);
        }
        return;
    }

    if (topic === 'cultivo/camera/heartbeat') {
        cameraRuntimeStatus.last_heartbeat_at = new Date().toISOString();
        cameraRuntimeStatus.streaming = Boolean(payload.streaming);
        if (typeof payload.cpu_temp === 'number') {
            cameraRuntimeStatus.cpu_temp = payload.cpu_temp;
        }
        if (
            !cameraRuntimeStatus.streaming &&
            cameraRuntimeStatus.last_stream_start_at &&
            (Date.now() - new Date(cameraRuntimeStatus.last_stream_start_at).getTime() > 15000)
        ) {
            cameraRuntimeStatus.last_stream_start_at = null;
        }
        syncLatestCaptureTimestamp();
        persistCameraRuntimeStatus();
        return;
    }

    if (topic === 'cultivo/camera/events') {
        const nowIso = new Date().toISOString();
        cameraRuntimeStatus.last_event = payload.event || null;
        cameraRuntimeStatus.last_event_at = nowIso;
        if (payload.event === 'stream_started') {
            cameraRuntimeStatus.streaming = true;
            if (!cameraRuntimeStatus.last_stream_start_at) {
                cameraRuntimeStatus.last_stream_start_at = nowIso;
            }
        } else if (payload.event === 'stream_stopped' || payload.event === 'stream_timeout') {
            cameraRuntimeStatus.streaming = false;
            cameraRuntimeStatus.last_stream_start_at = null;
        } else if (payload.event === 'photo_captured' || payload.event === 'scheduled_capture_completed') {
            cameraRuntimeStatus.last_capture_at = nowIso;
        }
        persistCameraRuntimeStatus();
        return;
    }

    if (topic === 'cultivo/camera/commands') {
        const nowIso = new Date().toISOString();
        if (payload.cmd === 'stream_start') {
            cameraRuntimeStatus.last_stream_start_at = nowIso;
            persistCameraRuntimeStatus();
        } else if (payload.cmd === 'stream_stop') {
            cameraRuntimeStatus.streaming = false;
            cameraRuntimeStatus.last_stream_start_at = null;
            persistCameraRuntimeStatus();
        }
        return;
    }

    // Monitoreo y Auto-Reparación de Broadlink RM4 Mini
    if (topic === 'cultivo/broadlink/status') {
        const statusText = payload.message || msgStr;
        console.log(`[${new Date().toISOString()}] 📡 Broadlink Status: ${statusText}`);
        try {
            const ipMatch = statusText.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
            let cached = { online: true, rm4Ip: '192.168.100.7', lastMessage: statusText, updatedAt: new Date().toISOString() };
            if (fs.existsSync('/tmp/broadlink_rm4_status.json')) {
                try { cached = { ...JSON.parse(fs.readFileSync('/tmp/broadlink_rm4_status.json', 'utf8')), ...cached }; } catch(e) {}
            }
            if (ipMatch) cached.rm4Ip = ipMatch[1];
            cached.online = !statusText.toLowerCase().includes('error') && !statusText.includes('No se encontró');
            cached.lastMessage = statusText;
            cached.updatedAt = new Date().toISOString();
            fs.writeFileSync('/tmp/broadlink_rm4_status.json', JSON.stringify(cached, null, 2), 'utf8');
        } catch (e) {}

        if (
            (statusText.includes('Error al entrar en modo aprendizaje') || statusText.includes('No se ha detectado el Broadlink')) &&
            Date.now() - lastBroadlinkHealTime > 15000
        ) {
            lastBroadlinkHealTime = Date.now();
            console.log(`[BROADLINK AUTO-HEAL] 🔧 Error de sesión detectado en RM4 Mini. Forzando re-autenticación remota del puente...`);
            const { exec } = require('child_process');
            const healCmd = `
              LINE=$(grep -h "New client connected" /var/log/mosquitto/mosquitto.log.1 /var/log/mosquitto/mosquitto.log 2>/dev/null | grep -i "broadlink-bridge" | tail -n 1)
              if [ -n "$LINE" ]; then
                ADDR=$(echo "$LINE" | sed -n 's/.*from \\([0-9.]*:[0-9]*\\) as.*/\\1/p')
                IP=$(echo "$ADDR" | cut -d: -f1)
                PORT=$(echo "$ADDR" | cut -d: -f2)
                if [ -n "$IP" ] && [ -n "$PORT" ]; then
                  ACTIVE=$(ss -tn state established "( sport = :1883 and dst = $IP and dport = :$PORT )" | tail -n +2)
                  if [ -n "$ACTIVE" ]; then
                    ss -K dst "$IP" dport = "$PORT"
                    exit 0
                  fi
                fi
              fi
              ss -K state established '( sport = :1883 and dst != 127.0.0.1 )'
            `;
            exec(healCmd, () => {
                console.log(`[BROADLINK AUTO-HEAL] ✅ Socket reiniciado. El puente en Raspberry Pi re-autenticará el RM4 automáticamente.`);
            });
        }
        return;
    }
    
    // Check ESP32 Soil Sensor
    if (topic.includes('soil/esp32')) {
        try {
            console.log(`[${new Date().toISOString()}] ESP32 Soil MAC: ${payload.mac} -> S1:${payload.s1_pct}% S2:${payload.s2_pct}% S3:${payload.s3_pct}% S4:${payload.s4_pct}% S5:${payload.s5_pct}%`);
            
            const { data: sensors } = await getSupabase('core_soil_sensors');
            if (sensors) {
                const CARPA2_ROOM_ID = '5a650ff8-9b93-40cc-a7f9-c672bad50014';
                let mapping = {};
                if (payload.mac && payload.mac.toUpperCase() === '04:B2:47:96:AF:E8') {
                    mapping = {
                        s1: 'Sensor Humedad 1', s2: 'Sensor Humedad 2', s3: 'Sensor Humedad 3', s4: 'Sensor Humedad 4', s5: 'Sensor Humedad 5'
                    };
                } else if (payload.mac && payload.mac.toUpperCase() === 'B4:BF:E9:C9:F9:AC') {
                    mapping = {
                        s1: 'Sensor Humedad 6', s2: 'Sensor Humedad 7', s3: 'Sensor Humedad 8', s4: 'Sensor Humedad 9', s5: 'Sensor Humedad 10'
                    };
                } else {
                    console.error("[Warn] ESP32 MAC desconocida:", payload.mac);
                    return;
                }

                for (const [key, name] of Object.entries(mapping)) {
                    if (payload[`${key}_pct`] !== undefined) {
                        const matchedSensor = sensors.find(s => s.name === name && s.room_id === CARPA2_ROOM_ID);
                        if (matchedSensor) {
                            const { error } = await insertSupabase('soil_telemetry', {
                                sensor_id: matchedSensor.id,
                                moisture_pct: payload[`${key}_pct`],
                                raw_value: payload[`${key}_raw`] || 0
                            });
                            if (error) {
                                console.error(`Error guardando soil telemetría para ${name}:`, error.message);
                            } else {
                                console.log(`[OK] Telemetría guardada para sensor ESP32 (${name})`);
                            }
                        } else {
                            console.error(`[Warn] No se encontró el sensor ${name} en Carpa 2`);
                        }
                    }
                }
            } else {
                console.error("[Error] Falló la consulta a core_soil_sensors");
            }
        } catch (err) {
            console.error(`[Error] en ESP32 handler:`, err);
        }
        return;
    }

    // Check ESP32 Plant Electrophysiology Biosensor
    if (topic.includes('electrophysiology')) {
        try {
            console.log(`[${new Date().toISOString()}] 🌿 Phyto Biosensor MAC: ${payload.mac} -> V:${payload.voltage_mv}mV Base:${payload.baseline_mv}mV Stress:${payload.stress_index}% Event:${payload.event} (ADS:${payload.ads_online})`);
            
            const now = Date.now();
            const lastSaved = lastPhytoSaveTime[payload.mac] || 0;
            const isSignificantEvent = payload.event === 'stress_spike' || payload.event === 'action_potential';

            // Guardar cada 15 segundos o inmediatamente si hay un evento significativo
            if (now - lastSaved >= 15000 || isSignificantEvent) {
                lastPhytoSaveTime[payload.mac] = now;

                const record = {
                    mac: payload.mac || 'ESP32-Phyto',
                    room_id: payload.room_id || '5a650ff8-9b93-40cc-a7f9-c672bad50014',
                    plant_tag: payload.plant_tag || 'Carpa2_PlantaCentinela_01',
                    voltage_mv: Number(payload.voltage_mv) || (payload.ch1 ? Number(payload.ch1.voltage_mv) : 0),
                    baseline_mv: Number(payload.baseline_mv) || (payload.ch1 ? Number(payload.ch1.baseline_mv) : 1650),
                    stress_index: Number(payload.stress_index) || (payload.ch1 ? Number(payload.ch1.stress_index) : 0),
                    event: payload.event || (payload.ch1 ? payload.ch1.event : 'steady'),
                    ch1: payload.ch1 || {
                        voltage_mv: Number(payload.voltage_mv) || 0,
                        baseline_mv: Number(payload.baseline_mv) || 1650,
                        stress_index: Number(payload.stress_index) || 0,
                        event: payload.event || 'steady'
                    },
                    ch2: payload.ch2 || null,
                    ads_online: payload.ads_online !== false,
                    timestamp: new Date().toISOString()
                };

                const { error } = await insertSupabase('device_logs', {
                    device_ip: payload.mac || 'ESP32-Phyto',
                    event: JSON.stringify(record),
                    source: 'plant_electrophysiology'
                });

                if (error) console.error("Error guardando telemetría de electrofisiología:", error.message);
                else {
                    const ch2Text = record.ch2 ? ` | CH2: ${record.ch2.voltage_mv} mV` : '';
                    console.log(`[OK] Telemetría bioeléctrica guardada en BD (CH1: ${record.voltage_mv} mV${ch2Text})`);
                }
            }
        } catch(e) {
            console.error("[Error] en electrophysiology handler:", e.message);
        }
        return;
    }

    if (topic === 'cultivo/climate/photoperiod_recheck') {
        const extraId = typeof payload?.deviceId === 'string' ? [payload.deviceId] : [];
        console.log('[CLIMA AUTO] 🔄 Recheck físico de interruptores Shelly solicitado:', extraId[0] || 'asignado');
        pollAllShellySwitches(extraId);
        return;
    }

    if (topic === 'logger_rpc/rpc' && payload.id === 998 && payload.result) {
        const deviceId = payload.src;
        if (typeof payload.result.output === 'boolean') {
            const nowIso = new Date().toISOString();
            saveShellySwitchRuntime(deviceId, {
                name: deviceNames[deviceId] || null,
                online: true,
                output: payload.result.output,
                lastSeenAt: nowIso,
            });

            const ctrl = readAutopilotControl();
            if (deviceId === ctrl.photoperiodShellyId) {
                const prevMode = isLightOn;
                isLightOn = payload.result.output;
                console.log(`[CLIMA AUTO] 💡 Estado físico en vivo del Shelly asignado (${deviceId}): ${isLightOn ? 'DÍA (Luces ON)' : 'NOCHE (Luces OFF)'}`);
                if (prevMode !== isLightOn && lastKnownTC !== null && lastKnownRH !== null && lastKnownVPD !== null) {
                    evaluateClimateAutomation(lastKnownTC, lastKnownRH, lastKnownVPD, { forceEval: true });
                }
            }

            const camCfg = getCameraShellyConfig();
            if (deviceId === camCfg.linked_shelly_device_id) {
                publishCameraLightState(deviceId, payload.result.output);
                console.log(`[VISION AUTO] 💡 Estado físico en vivo del Shelly vinculado (${deviceId}): ${payload.result.output ? 'ENCENDIDO (Captura Habilitada)' : 'APAGADO (Pausa Nocturna)'}`);
            }
        }
        return;
    }

    if (topic === 'logger_rpc/rpc' && payload.id === 999 && payload.result) {
        const name = payload.result.name || (payload.result.device && payload.result.device.name) || (payload.result.sys && payload.result.sys.device && payload.result.sys.device.name);
        const deviceId = payload.src;
        if (name && deviceId) {
            deviceNames[deviceId] = name;
            saveShellySwitchRuntime(deviceId, {
                name,
                online: true,
                lastSeenAt: new Date().toISOString(),
            });
            const ctrl = readAutopilotControl();
            if (deviceId === ctrl.photoperiodShellyId && ctrl.photoperiodShellyName !== name) {
                writeAutopilotControl({ photoperiodShellyName: name });
            }
            console.log(`[Cache] Nombre actualizado: ${deviceId} -> ${name}`);
        }
        return;
    }

    if (topic === 'cultivo/script_timers') {
        try {
            if (payload.deviceId && payload.next_epoch) {
                console.log(`[DEBUG] Received script_timers for ${payload.deviceId}: ${payload.next_epoch}`);
                scriptTimers[payload.deviceId] = payload.next_epoch;
                setTimeout(() => { delete scriptTimers[payload.deviceId]; }, 30000);
            }
        } catch(e) { console.error("Error parsing script_timers payload:", e.message); }
        return;
    }

    if ((payload.method === 'NotifyStatus' || payload.method === 'NotifyFullStatus') && payload.params) {
        const deviceId = topic.split('/')[0];
        if (!deviceId.startsWith('shelly')) return;

        if (!deviceNames[deviceId]) {
            client.publish(`${deviceId}/rpc`, JSON.stringify({id: 999, src: 'logger_rpc', method: 'Shelly.GetDeviceInfo'}));
        }

        if (payload.params['switch:0']) {
            const state = payload.params['switch:0'];
            if (typeof state.output === 'boolean') {
                const eventStr = state.output ? 'on' : 'off';
                console.log(`[${new Date().toISOString()}] Evento detectado: ${deviceId} -> ${eventStr}`);
                saveShellySwitchRuntime(deviceId, {
                    name: deviceNames[deviceId] || null,
                    online: true,
                    output: state.output,
                    lastSeenAt: new Date().toISOString(),
                });
                const { error } = await insertSupabase('device_logs', { device_ip: deviceId, event: eventStr, source: 'mqtt_logger' });
                if (error) console.error("Error al guardar en Supabase:", error.message);

                // Detectar cambio de fotoperiodo estricto por Shelly asignado y vinculación con Cámara Cenital
                const camCfg = getCameraShellyConfig();
                const isLinkedCameraShelly = deviceId === camCfg.linked_shelly_device_id;
                const assignedClimateShelly = readAutopilotControl().photoperiodShellyId;

                if (deviceId === assignedClimateShelly) {
                    const prevMode = isLightOn;
                    isLightOn = state.output;
                    console.log(`[CLIMA AUTO] 💡 Fotoperiodo actualizado: ${isLightOn ? 'DÍA (Luces ON)' : 'NOCHE (Luces OFF)'} por ${deviceId} (${deviceNames[deviceId] || 'Shelly'})`);

                    if (prevMode !== isLightOn && lastKnownTC !== null && lastKnownRH !== null && lastKnownVPD !== null) {
                        evaluateClimateAutomation(lastKnownTC, lastKnownRH, lastKnownVPD, { forceEval: true });
                    }
                }

                if (isLinkedCameraShelly) {
                    publishCameraLightState(deviceId, state.output);
                    if (cameraAutoPreStopTimer) {
                        clearTimeout(cameraAutoPreStopTimer);
                        cameraAutoPreStopTimer = null;
                    }
                    if (cameraAutoCaptureTimer) {
                        clearTimeout(cameraAutoCaptureTimer);
                        cameraAutoCaptureTimer = null;
                    }

                    if (state.output === true && camCfg.auto_capture_on_shelly_on) {
                        console.log(`[VISION AUTO] 📸 Shelly vinculado (${deviceId}) ENCENDIDO -> stream_stop preventivo en 5s y captura en 8s...`);
                        cameraAutoPreStopTimer = setTimeout(() => {
                            cameraAutoPreStopTimer = null;
                            publishCameraStreamStop('shelly_light_on_pre_guard');
                        }, 5000);
                        cameraAutoCaptureTimer = setTimeout(() => {
                            cameraAutoCaptureTimer = null;
                            client.publish('cultivo/camera/commands', JSON.stringify({
                                cmd: 'capture_now',
                                trigger: 'shelly_light_on',
                                shelly_id: deviceId,
                                requested_at: new Date().toISOString()
                            }), { qos: 1 });
                            console.log(`[VISION AUTO] 📸 Comando capture_now enviado a la cámara tras encendido de ${deviceId}.`);
                        }, 8000);
                    } else if (state.output === false) {
                        console.log(`[VISION AUTO] 🌙 Shelly vinculado (${deviceId}) APAGADO -> Cámara en pausa nocturna.`);
                    }
                }

                if (pendingNotifications[deviceId]) {
                    clearTimeout(pendingNotifications[deviceId]);
                    delete pendingNotifications[deviceId];
                }
                
                if (lastNotifiedState[deviceId] !== eventStr) {
                    pendingNotifications[deviceId] = setTimeout(() => {
                        lastNotifiedState[deviceId] = eventStr;
                        notifyWhatsApp(deviceId, eventStr, state);
                        delete pendingNotifications[deviceId];
                    }, 15000);
                } else {
                    console.log(`[Debounce] Mensaje de WhatsApp omitido para ${deviceId} (estado ya era ${eventStr})`);
                }
            }
        }

        if (payload.params['temperature:0'] || payload.params['humidity:0']) {
            const tC = payload.params['temperature:0']?.tC;
            const rh = payload.params['humidity:0']?.rh;
            
            if (typeof tC === 'number' || typeof rh === 'number') {
                queueShellyHtReading(deviceId, tC, rh);
            }
        }
    }
  } catch (error) {
      // Ignorar parse JSON error
  }
});
