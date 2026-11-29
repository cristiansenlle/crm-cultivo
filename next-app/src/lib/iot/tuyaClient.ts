import crypto from 'crypto';

export type TuyaAcMode = 'cold' | 'hot' | 'wet' | 'wind';
export type TuyaFanSpeed = 'low' | 'med' | 'high';

export interface TuyaAcCommandPayload {
  Power?: boolean;
  mode?: TuyaAcMode;
  temp_set?: number;
  windspeed?: TuyaFanSpeed;
  Sleeping_mode?: boolean;
  windshakeH?: boolean;
  TimerOn?: number;
  TimerOff?: number;
}

export interface TuyaAcState {
  deviceId: string;
  name: string;
  productName: string;
  online: boolean;
  power: boolean;
  mode: TuyaAcMode;
  tempSet: number;
  tempCurrent: number | null;
  windspeed: TuyaFanSpeed;
  sleepingMode: boolean;
  windshakeH: boolean;
  timerOn: number;
  timerOff: number;
  faultCode: number;
  waterFull: boolean;
  sensorErrors: string[];
  updatedAt: string;
  rawProperties: Record<string, any>;
}

const VALID_MODES: TuyaAcMode[] = ['cold', 'hot', 'wet', 'wind'];
const VALID_FAN_SPEEDS: TuyaFanSpeed[] = ['low', 'med', 'high'];

let cachedToken: { accessToken: string; expiresAt: number } | null = null;

function getTuyaConfig() {
  return {
    endpoint: (process.env.TUYA_API_ENDPOINT || 'https://openapi.tuyaeu.com').replace(/\/+$/, ''),
    accessId: (process.env.TUYA_ACCESS_ID || '').trim(),
    accessSecret: (process.env.TUYA_ACCESS_SECRET || '').trim(),
    defaultDeviceId: (process.env.TUYA_AC_DEVICE_ID || '').trim(),
  };
}

export function isTuyaConfigured(): boolean {
  const cfg = getTuyaConfig();
  return Boolean(cfg.accessId && cfg.accessSecret && cfg.defaultDeviceId);
}

function buildSignHeaders(
  method: string,
  urlPath: string,
  bodyStr: string,
  accessToken?: string
): Record<string, string> {
  const cfg = getTuyaConfig();
  const t = Date.now().toString();
  const bodyHash = crypto.createHash('sha256').update(bodyStr || '', 'utf8').digest('hex');
  const stringToSign = [method.toUpperCase(), bodyHash, '', urlPath].join('\n');
  const signPayload = accessToken
    ? `${cfg.accessId}${accessToken}${t}${stringToSign}`
    : `${cfg.accessId}${t}${stringToSign}`;
  const sign = crypto
    .createHmac('sha256', cfg.accessSecret)
    .update(signPayload, 'utf8')
    .digest('hex')
    .toUpperCase();

  const headers: Record<string, string> = {
    client_id: cfg.accessId,
    sign,
    t,
    sign_method: 'HMAC-SHA256',
  };
  if (accessToken) {
    headers.access_token = accessToken;
  }
  if (bodyStr) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

async function getAccessToken(forceRefresh = false): Promise<string> {
  const cfg = getTuyaConfig();
  if (!cfg.accessId || !cfg.accessSecret) {
    throw new Error('Faltan TUYA_ACCESS_ID o TUYA_ACCESS_SECRET en variables de entorno.');
  }
  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedToken.expiresAt) {
    return cachedToken.accessToken;
  }

  const urlPath = '/v1.0/token?grant_type=1';
  const headers = buildSignHeaders('GET', urlPath, '');
  const res = await fetch(`${cfg.endpoint}${urlPath}`, { method: 'GET', headers, cache: 'no-store' });
  const data = await res.json();
  if (!data?.success || !data?.result?.access_token) {
    throw new Error(`Tuya auth error (${data?.code || res.status}): ${data?.msg || 'No se pudo obtener token'}`);
  }
  const ttlSec = Number(data.result.expire_time || 7200);
  cachedToken = {
    accessToken: data.result.access_token,
    expiresAt: now + Math.max(60, ttlSec - 300) * 1000,
  };
  return cachedToken.accessToken;
}

async function tuyaRequest<T = any>(
  method: 'GET' | 'POST',
  urlPath: string,
  bodyObj?: Record<string, any>
): Promise<T> {
  const cfg = getTuyaConfig();
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';

  const run = async (forceRefresh: boolean) => {
    const token = await getAccessToken(forceRefresh);
    const headers = buildSignHeaders(method, urlPath, bodyStr, token);
    const res = await fetch(`${cfg.endpoint}${urlPath}`, {
      method,
      headers,
      body: bodyStr || undefined,
      cache: 'no-store',
    });
    return res.json();
  };

  let data = await run(false);
  if (!data?.success && (data?.code === 1010 || data?.code === 1011)) {
    cachedToken = null;
    data = await run(true);
  }
  if (!data?.success) {
    throw new Error(`Tuya API error (${data?.code ?? 'unknown'}): ${data?.msg || 'Error en solicitud'}`);
  }
  return data;
}

export async function getTuyaAcStatus(deviceId?: string): Promise<TuyaAcState> {
  const cfg = getTuyaConfig();
  const targetId = (deviceId || cfg.defaultDeviceId).trim();
  if (!targetId) {
    throw new Error('TUYA_AC_DEVICE_ID no está configurado.');
  }

  const [thingRes, shadowRes] = await Promise.all([
    tuyaRequest<any>('GET', `/v2.0/cloud/thing/${targetId}`),
    tuyaRequest<any>('GET', `/v2.0/cloud/thing/${targetId}/shadow/properties`),
  ]);

  const thing = thingRes?.result || {};
  const propList: Array<{ code: string; value: any; time?: number }> = shadowRes?.result?.properties || [];
  const rawProperties: Record<string, any> = {};
  let maxTime = 0;

  for (const p of propList) {
    rawProperties[p.code] = p.value;
    if (typeof p.time === 'number' && p.time > maxTime) {
      maxTime = p.time;
    }
  }

  const modeRaw = String(rawProperties.mode || 'cold');
  const mode: TuyaAcMode = VALID_MODES.includes(modeRaw as TuyaAcMode) ? (modeRaw as TuyaAcMode) : 'cold';

  const fanRaw = String(rawProperties.windspeed || 'low');
  const windspeed: TuyaFanSpeed = VALID_FAN_SPEEDS.includes(fanRaw as TuyaFanSpeed)
    ? (fanRaw as TuyaFanSpeed)
    : 'low';

  const faultCode = Number(rawProperties.Fault || 0) || 0;
  const sensorErrors: string[] = [];
  if ((faultCode & 1) !== 0) sensorErrors.push('E1: Error en sensor de temperatura ambiente');
  if ((faultCode & 2) !== 0) sensorErrors.push('E2: Error en sensor de serpentina/evaporador');
  const waterFull = (faultCode & 4) !== 0;

  const tempSetNum = Number(rawProperties.temp_set);
  const tempCurNum = Number(rawProperties.temp_current);

  return {
    deviceId: targetId,
    name: thing.custom_name || thing.name || 'Aire Acondicionado Portátil',
    productName: thing.product_name || 'Portable Air Conditioner',
    online: Boolean(thing.is_online),
    power: Boolean(rawProperties.Power),
    mode,
    tempSet: Number.isFinite(tempSetNum) ? Math.min(31, Math.max(16, Math.round(tempSetNum))) : 24,
    tempCurrent: Number.isFinite(tempCurNum) ? tempCurNum : null,
    windspeed,
    sleepingMode: Boolean(rawProperties.Sleeping_mode),
    windshakeH: Boolean(rawProperties.windshakeH),
    timerOn: Number(rawProperties.TimerOn || 0) || 0,
    timerOff: Number(rawProperties.TimerOff || 0) || 0,
    faultCode,
    waterFull,
    sensorErrors,
    updatedAt: maxTime > 0 ? new Date(maxTime).toISOString() : new Date().toISOString(),
    rawProperties,
  };
}

export function sanitizeTuyaProperties(input: Record<string, any>): TuyaAcCommandPayload {
  const clean: TuyaAcCommandPayload = {};

  if (typeof input.Power === 'boolean') {
    clean.Power = input.Power;
  }
  if (input.mode !== undefined && VALID_MODES.includes(input.mode)) {
    clean.mode = input.mode;
  }
  if (input.temp_set !== undefined && input.temp_set !== null && input.temp_set !== '') {
    const t = Math.round(Number(input.temp_set));
    if (Number.isFinite(t)) {
      clean.temp_set = Math.min(31, Math.max(16, t));
    }
  }
  if (input.windspeed !== undefined && VALID_FAN_SPEEDS.includes(input.windspeed)) {
    clean.windspeed = input.windspeed;
  }
  if (typeof input.Sleeping_mode === 'boolean') {
    clean.Sleeping_mode = input.Sleeping_mode;
  }
  if (typeof input.windshakeH === 'boolean') {
    clean.windshakeH = input.windshakeH;
  }
  if (input.TimerOn !== undefined && Number.isFinite(Number(input.TimerOn))) {
    clean.TimerOn = Math.min(1440, Math.max(0, Math.round(Number(input.TimerOn))));
  }
  if (input.TimerOff !== undefined && Number.isFinite(Number(input.TimerOff))) {
    clean.TimerOff = Math.min(1440, Math.max(0, Math.round(Number(input.TimerOff))));
  }

  // En modo Deshumidificar o Ventilador no aplica termostato de temperatura
  if (clean.mode === 'wet' || clean.mode === 'wind') {
    delete clean.temp_set;
  }

  // Si la orden apaga explícitamente el equipo, descartar propiedades de operación activa
  if (clean.Power === false) {
    delete clean.mode;
    delete clean.temp_set;
    delete clean.windspeed;
    delete clean.Sleeping_mode;
    delete clean.windshakeH;
    delete clean.TimerOff;
  }

  return clean;
}

export async function issueTuyaProperties(
  props: Record<string, any>,
  deviceId?: string
): Promise<{ success: boolean; raw: any }> {
  const cfg = getTuyaConfig();
  const targetId = (deviceId || cfg.defaultDeviceId).trim();
  if (!targetId) {
    throw new Error('TUYA_AC_DEVICE_ID no está configurado.');
  }

  const sanitized = sanitizeTuyaProperties(props);
  const keys = Object.keys(sanitized);
  if (keys.length === 0) {
    throw new Error('No se recibieron propiedades válidas para enviar al Aire Portátil.');
  }

  const urlPath = `/v2.0/cloud/thing/${targetId}/shadow/properties/issue`;

  // Si se enciende junto con cambio de modo/temp, despertar el equipo primero
  if (sanitized.Power === true && keys.length > 1) {
    await tuyaRequest('POST', urlPath, {
      properties: JSON.stringify({ Power: true }),
    });
    await new Promise(resolve => setTimeout(resolve, 450));
    const { Power: _omit, ...rest } = sanitized;
    const raw = await tuyaRequest('POST', urlPath, {
      properties: JSON.stringify(rest),
    });
    return { success: true, raw };
  }

  const raw = await tuyaRequest('POST', urlPath, {
    properties: JSON.stringify(sanitized),
  });
  return { success: true, raw };
}

export function describeTuyaCommand(props: Record<string, any>): string {
  if (!props || typeof props !== 'object') return 'Comando Wi-Fi';
  if (props.Power === false) {
    const offParts = ['Apagado'];
    if (typeof props.TimerOn === 'number' && props.TimerOn > 0) {
      offParts.push(`Timer ON ${props.TimerOn}m`);
    }
    return offParts.join(' • ');
  }

  const modeLabels: Record<string, string> = {
    cold: 'Frío',
    hot: 'Calor',
    wet: 'Deshumidificar',
    wind: 'Ventilador',
  };
  const fanLabels: Record<string, string> = {
    low: 'Vel. Baja',
    med: 'Vel. Media',
    high: 'Vel. Alta',
  };

  const parts: string[] = [];
  if (props.mode && modeLabels[props.mode]) {
    parts.push(modeLabels[props.mode]);
  } else if (props.Power === true) {
    parts.push('Encendido');
  }
  if (typeof props.temp_set === 'number' && props.mode !== 'wet' && props.mode !== 'wind') {
    parts.push(`${props.temp_set}°C`);
  }
  if (props.windspeed && fanLabels[props.windspeed]) {
    parts.push(fanLabels[props.windspeed]);
  }
  if (props.windshakeH === true) parts.push('Oscilación ON');
  else if (props.windshakeH === false) parts.push('Oscilación OFF');
  if (props.Sleeping_mode === true) parts.push('Sleep ON');
  else if (props.Sleeping_mode === false) parts.push('Sleep OFF');
  if (typeof props.TimerOff === 'number' && props.TimerOff > 0) {
    parts.push(`Apagar en ${props.TimerOff}m`);
  }
  if (typeof props.TimerOn === 'number' && props.TimerOn > 0) {
    parts.push(`Encender en ${props.TimerOn}m`);
  }

  return parts.join(' • ') || 'Aire Portátil Wi-Fi';
}
