import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  describeTuyaCommand,
  getTuyaAcStatus,
  isTuyaConfigured,
  issueTuyaProperties,
  sanitizeTuyaProperties,
  TuyaAcState,
} from '@/lib/iot/tuyaClient';
import { triggerManualOverrideHold } from '@/lib/iot/autopilotControl';

export const dynamic = 'force-dynamic';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const supabase = createClient(supabaseUrl, supabaseKey);

const EQUIPMENT_NAME = 'Aire Portátil';
const EQUIPMENT_STATE_FILE =
  process.platform === 'win32'
    ? path.join(os.tmpdir(), 'broadlink_equipment_state.json')
    : '/tmp/broadlink_equipment_state.json';

function syncDigitalTwinFromTuyaState(
  state: TuyaAcState,
  opts?: {
    source?: 'manual' | 'automation' | 'manual_sync';
    activeCommandId?: string | null;
    activeCommandName?: string | null;
  }
) {
  try {
    let store: { equipmentStates: Record<string, any>; executingSequence: any } = {
      equipmentStates: {},
      executingSequence: null,
    };
    if (fs.existsSync(EQUIPMENT_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EQUIPMENT_STATE_FILE, 'utf8'));
      store = {
        equipmentStates:
          parsed.equipmentStates && typeof parsed.equipmentStates === 'object' ? parsed.equipmentStates : {},
        executingSequence: parsed.executingSequence || null,
      };
    }

    const prev = store.equipmentStates[EQUIPMENT_NAME];
    const nextPowerState: 'on' | 'off' = state.power ? 'on' : 'off';
    const powerFlipped = prev && prev.powerState !== nextPowerState;

    const liveLabel = describeTuyaCommand({
      Power: state.power,
      mode: state.mode,
      temp_set: state.tempSet,
      windspeed: state.windspeed,
      Sleeping_mode: state.sleepingMode,
      windshakeH: state.windshakeH,
    });

    store.equipmentStates[EQUIPMENT_NAME] = {
      equipment: EQUIPMENT_NAME,
      powerState: nextPowerState,
      activeCommandId:
        opts?.activeCommandId !== undefined
          ? opts.activeCommandId
          : powerFlipped
          ? null
          : (prev?.activeCommandId ?? null),
      activeCommandName: opts?.activeCommandName || liveLabel,
      isSequence: false,
      source: opts?.source || (powerFlipped ? 'manual_sync' : prev?.source || 'manual_sync'),
      ruleName: opts?.source === 'manual' ? null : powerFlipped ? null : (prev?.ruleName ?? null),
      updatedAt: new Date().toISOString(),
    };

    fs.writeFileSync(EQUIPMENT_STATE_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (e) {
    // Ignorar error de fs en entornos sin permisos /tmp
  }
}

async function fetchTuyaPresets() {
  const { data, error } = await supabase
    .from('broadlink_commands')
    .select('*')
    .ilike('hex_code', 'TUYA:%')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

function buildBasePresets(deviceId: string) {
  const ipTag = `tuya:${deviceId}`;
  return [
    {
      name: 'Aire Portátil — Modo Frío (24°C)',
      hex_code: 'TUYA:' + JSON.stringify({ Power: true, mode: 'cold', temp_set: 24, windspeed: 'high' }),
      device_ip: JSON.stringify({
        equipment: EQUIPMENT_NAME,
        order: 1,
        ip: ipTag,
        powerEffect: 'on',
      }),
    },
    {
      name: 'Aire Portátil — Modo Calor (21°C)',
      hex_code: 'TUYA:' + JSON.stringify({ Power: true, mode: 'hot', temp_set: 21, windspeed: 'med' }),
      device_ip: JSON.stringify({
        equipment: EQUIPMENT_NAME,
        order: 2,
        ip: ipTag,
        powerEffect: 'on',
      }),
    },
    {
      name: 'Aire Portátil — Deshumidificar',
      hex_code: 'TUYA:' + JSON.stringify({ Power: true, mode: 'wet', windspeed: 'low' }),
      device_ip: JSON.stringify({
        equipment: EQUIPMENT_NAME,
        order: 3,
        ip: ipTag,
        powerEffect: 'on',
      }),
    },
    {
      name: 'Aire Portátil — Ventilador',
      hex_code: 'TUYA:' + JSON.stringify({ Power: true, mode: 'wind', windspeed: 'med' }),
      device_ip: JSON.stringify({
        equipment: EQUIPMENT_NAME,
        order: 4,
        ip: ipTag,
        powerEffect: 'on',
      }),
    },
    {
      name: 'Aire Portátil — Apagar',
      hex_code: 'TUYA:' + JSON.stringify({ Power: false }),
      device_ip: JSON.stringify({
        equipment: EQUIPMENT_NAME,
        order: 5,
        ip: ipTag,
        powerEffect: 'off',
      }),
    },
  ];
}

export async function GET() {
  try {
    if (!isTuyaConfigured()) {
      const presets = await fetchTuyaPresets().catch(() => []);
      return NextResponse.json(
        {
          success: false,
          configured: false,
          error: 'Faltan credenciales TUYA_* en .env.local',
          presets,
        },
        { status: 503 }
      );
    }

    const [state, presets, telemetryRes, profileRes, deviceLogsRes, rulesRes] = await Promise.all([
      getTuyaAcStatus(),
      fetchTuyaPresets(),
      supabase.from('daily_telemetry').select('*').order('created_at', { ascending: false }).limit(1),
      supabase.from('climate_profiles').select('*').eq('is_active', true).limit(1),
      supabase
        .from('device_logs')
        .select('event, device_ip, created_at')
        .eq('source', 'mqtt_logger')
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('climate_automation_rules')
        .select('id, name, command_id, is_active, priority, target_parameter, threshold_source, mode')
        .order('priority', { ascending: true }),
    ]);

    syncDigitalTwinFromTuyaState(state);

    const latestLightLog = (deviceLogsRes.data || []).find(l => l.event === 'on' || l.event === 'off');
    const isLightOn = latestLightLog ? latestLightLog.event === 'on' : true;
    const presetIds = new Set(presets.map((p: any) => p.id));
    const linkedRules = (rulesRes.data || []).filter((r: any) => r.command_id && presetIds.has(r.command_id));

    return NextResponse.json({
      success: true,
      configured: true,
      state,
      presets,
      shellyTelemetry: telemetryRes.data?.[0] || null,
      activeProfile: profileRes.data?.[0] || null,
      isLightOn,
      linkedRules,
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    if (!isTuyaConfigured()) {
      return NextResponse.json(
        { success: false, error: 'Faltan credenciales TUYA_* en el servidor.' },
        { status: 503 }
      );
    }

    const body = await req.json();
    const action = body.action || (body.properties ? 'set_properties' : '');

    if (action === 'set_properties') {
      const props = sanitizeTuyaProperties(body.properties || {});
      await issueTuyaProperties(props, body.deviceId);
      await new Promise(resolve => setTimeout(resolve, 600));
      const state = await getTuyaAcStatus(body.deviceId);
      syncDigitalTwinFromTuyaState(state, {
        source: 'manual',
        activeCommandId: null,
        activeCommandName: describeTuyaCommand({ ...state.rawProperties, ...props }),
      });
      const autopilotControl = triggerManualOverrideHold(
        `Control manual directo (${describeTuyaCommand(props)})`
      );
      return NextResponse.json({ success: true, state, autopilotControl });
    }

    if (action === 'seed_presets') {
      const existing = await fetchTuyaPresets();
      const deviceId = (process.env.TUYA_AC_DEVICE_ID || 'bfd5f245b9296a38e88pdi').trim();
      const basePresets = buildBasePresets(deviceId);

      const toInsert = basePresets.filter(
        base =>
          !existing.some(
            ex =>
              ex.name?.toLowerCase() === base.name.toLowerCase() ||
              ex.hex_code === base.hex_code
          )
      );

      if (toInsert.length > 0) {
        const { error } = await supabase.from('broadlink_commands').insert(toInsert);
        if (error) throw error;
      }

      const presets = await fetchTuyaPresets();
      return NextResponse.json({
        success: true,
        insertedCount: toInsert.length,
        presets,
      });
    }

    if (action === 'save_preset') {
      const name = String(body.name || '').trim();
      const props = sanitizeTuyaProperties(body.properties || {});
      if (props.TimerOn === 0) delete props.TimerOn;
      if (props.TimerOff === 0) delete props.TimerOff;

      const thermostatMode: 'shelly_master' | 'ac_internal' | undefined =
        body.thermostatMode === 'shelly_master' || body.thermostatMode === 'ac_internal'
          ? body.thermostatMode
          : undefined;

      if (thermostatMode === 'shelly_master' && props.Power !== false) {
        if (props.mode === 'cold') props.temp_set = 16;
        else if (props.mode === 'hot') props.temp_set = 31;
      }

      if (!name) {
        return NextResponse.json({ success: false, error: 'El nombre de la escena es obligatorio.' }, { status: 400 });
      }
      if (Object.keys(props).length === 0) {
        return NextResponse.json({ success: false, error: 'Propiedades inválidas.' }, { status: 400 });
      }

      const existing = await fetchTuyaPresets();
      const deviceId = (process.env.TUYA_AC_DEVICE_ID || 'bfd5f245b9296a38e88pdi').trim();
      let resolvedOrder = existing.length + 1;

      if (body.id) {
        const currentRow = existing.find(r => r.id === body.id);
        if (currentRow?.device_ip && currentRow.device_ip.trim().startsWith('{')) {
          try {
            const parsedMeta = JSON.parse(currentRow.device_ip);
            if (typeof parsedMeta.order === 'number') {
              resolvedOrder = parsedMeta.order;
            }
          } catch (e) {}
        }
      }

      const row = {
        name,
        hex_code: 'TUYA:' + JSON.stringify(props),
        device_ip: JSON.stringify({
          equipment: EQUIPMENT_NAME,
          order: resolvedOrder,
          ip: `tuya:${deviceId}`,
          powerEffect: props.Power === false ? 'off' : 'on',
          ...(thermostatMode ? { thermostatMode } : {}),
        }),
      };

      if (body.id) {
        const { error } = await supabase.from('broadlink_commands').update(row).eq('id', body.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('broadlink_commands').insert([row]);
        if (error) throw error;
      }

      const presets = await fetchTuyaPresets();
      return NextResponse.json({ success: true, presets });
    }

    if (action === 'delete_preset') {
      const { id } = body;
      if (!id) {
        return NextResponse.json({ success: false, error: 'Falta id de escena.' }, { status: 400 });
      }
      const { error } = await supabase.from('broadlink_commands').delete().eq('id', id);
      if (error) throw error;
      const presets = await fetchTuyaPresets();
      return NextResponse.json({ success: true, presets });
    }

    if (action === 'run_preset') {
      const { commandId } = body;
      if (!commandId) {
        return NextResponse.json({ success: false, error: 'Falta commandId.' }, { status: 400 });
      }
      const { data: cmd, error } = await supabase
        .from('broadlink_commands')
        .select('*')
        .eq('id', commandId)
        .single();
      if (error || !cmd) {
        return NextResponse.json({ success: false, error: 'Escena no encontrada.' }, { status: 404 });
      }
      if (!cmd.hex_code?.startsWith('TUYA:')) {
        return NextResponse.json({ success: false, error: 'El comando no es una escena Tuya Wi-Fi.' }, { status: 400 });
      }

      const props = sanitizeTuyaProperties(JSON.parse(cmd.hex_code.slice(5)));
      let targetDeviceId: string | undefined;
      try {
        const meta = JSON.parse(cmd.device_ip || '{}');
        if (typeof meta.ip === 'string' && meta.ip.startsWith('tuya:')) {
          targetDeviceId = meta.ip.slice(5);
        }
      } catch (e) {}

      await issueTuyaProperties(props, targetDeviceId);
      await new Promise(resolve => setTimeout(resolve, 600));
      const state = await getTuyaAcStatus(targetDeviceId);
      syncDigitalTwinFromTuyaState(state, {
        source: 'manual',
        activeCommandId: cmd.id,
        activeCommandName: cmd.name,
      });
      const autopilotControl = triggerManualOverrideHold(`Ejecución manual de escena "${cmd.name}"`);

      return NextResponse.json({ success: true, state, executedPreset: cmd.name, autopilotControl });
    }

    return NextResponse.json({ success: false, error: 'Acción no válida.' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
