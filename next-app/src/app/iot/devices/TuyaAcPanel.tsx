"use client";

import React, { useState, useEffect, useRef } from 'react';
import {
  Snowflake,
  Flame,
  Droplets,
  Wind,
  Power,
  RefreshCw,
  Wifi,
  WifiOff,
  Thermometer,
  AlertTriangle,
  Moon,
  MoveHorizontal,
  Plus,
  Minus,
  Play,
  Trash2,
  Sparkles,
  CheckCircle2,
  Loader2,
  Clock,
  Pencil,
  Copy,
  X,
  Wand2,
  SlidersHorizontal,
} from 'lucide-react';
import type { TuyaAcMode, TuyaFanSpeed, TuyaAcState } from '@/lib/iot/tuyaClient';

const MODE_OPTIONS: Array<{
  id: TuyaAcMode;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
  activeClass: string;
}> = [
  {
    id: 'cold',
    label: 'Frío',
    desc: 'Refrigeración con compresor',
    icon: Snowflake,
    activeClass: 'bg-cyan-600/25 border-cyan-500 text-cyan-200 shadow-lg shadow-cyan-950/50',
  },
  {
    id: 'hot',
    label: 'Calor',
    desc: 'Calefacción / bomba de calor',
    icon: Flame,
    activeClass: 'bg-orange-600/25 border-orange-500 text-orange-200 shadow-lg shadow-orange-950/50',
  },
  {
    id: 'wet',
    label: 'Deshumidificar',
    desc: 'Extracción de humedad sin enfríar fuerte',
    icon: Droplets,
    activeClass: 'bg-blue-600/25 border-blue-500 text-blue-200 shadow-lg shadow-blue-950/50',
  },
  {
    id: 'wind',
    label: 'Ventilador',
    desc: 'Solo recirculación de aire',
    icon: Wind,
    activeClass: 'bg-emerald-600/25 border-emerald-500 text-emerald-200 shadow-lg shadow-emerald-950/50',
  },
];

const FAN_OPTIONS: Array<{ id: TuyaFanSpeed; label: string }> = [
  { id: 'low', label: 'Baja' },
  { id: 'med', label: 'Media' },
  { id: 'high', label: 'Alta' },
];

const QUICK_TEMPS = [18, 20, 22, 24, 26];
const MODAL_QUICK_TEMPS = [18, 20, 22, 24, 26, 28];
const TIMER_PRESETS = [
  { minutes: 0, label: 'Off' },
  { minutes: 30, label: '30m' },
  { minutes: 60, label: '1h' },
  { minutes: 120, label: '2h' },
  { minutes: 240, label: '4h' },
];

type TriStateToggle = 'keep' | 'on' | 'off';

interface SceneFormState {
  id: string;
  name: string;
  power: boolean;
  mode: TuyaAcMode;
  tempSet: number;
  windspeed: TuyaFanSpeed | 'keep';
  windshakeH: TriStateToggle;
  sleepingMode: TriStateToggle;
  timerMinutes: number;
}

const DEFAULT_SCENE_FORM: SceneFormState = {
  id: '',
  name: '',
  power: true,
  mode: 'cold',
  tempSet: 24,
  windspeed: 'high',
  windshakeH: 'keep',
  sleepingMode: 'keep',
  timerMinutes: 0,
};

function parseTuyaPresetProps(hexCode: string): Record<string, any> | null {
  try {
    if (!hexCode?.startsWith('TUYA:')) return null;
    return JSON.parse(hexCode.slice(5));
  } catch {
    return null;
  }
}

function buildSceneProperties(form: SceneFormState): Record<string, any> {
  if (!form.power) {
    const offPayload: Record<string, any> = { Power: false };
    if (form.timerMinutes > 0) {
      offPayload.TimerOn = Math.min(1440, Math.max(1, Math.round(form.timerMinutes)));
    }
    return offPayload;
  }

  const payload: Record<string, any> = {
    Power: true,
    mode: form.mode,
  };

  if (form.mode === 'cold' || form.mode === 'hot') {
    payload.temp_set = Math.min(31, Math.max(16, Math.round(form.tempSet)));
  }
  if (form.windspeed !== 'keep') {
    payload.windspeed = form.windspeed;
  }
  if (form.windshakeH !== 'keep') {
    payload.windshakeH = form.windshakeH === 'on';
  }
  if (form.sleepingMode !== 'keep') {
    payload.Sleeping_mode = form.sleepingMode === 'on';
  }
  if (form.timerMinutes > 0) {
    payload.TimerOff = Math.min(1440, Math.max(1, Math.round(form.timerMinutes)));
  }

  return payload;
}

function generateSceneAutoName(form: SceneFormState): string {
  if (!form.power) {
    return form.timerMinutes > 0
      ? `Aire Portátil — Apagar (Encender en ${form.timerMinutes}m)`
      : 'Aire Portátil — Apagar';
  }

  const modeLabel = MODE_OPTIONS.find(m => m.id === form.mode)?.label || form.mode;
  const fanLabel = FAN_OPTIONS.find(f => f.id === form.windspeed)?.label;

  const parts: string[] = [modeLabel];
  if (form.mode === 'cold' || form.mode === 'hot') {
    parts.push(`${form.tempSet}°C`);
  }
  if (fanLabel) {
    parts.push(`Vel. ${fanLabel}`);
  }
  if (form.windshakeH === 'on') parts.push('Oscilación');
  if (form.sleepingMode === 'on') parts.push('Sleep');
  if (form.timerMinutes > 0) parts.push(`Timer ${form.timerMinutes}m`);

  return `Aire Portátil — ${parts.join(' • ')}`;
}

function formatTimerLabel(minutes: number): string {
  if (minutes <= 0) return 'Desactivado';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export default function TuyaAcPanel() {
  const [state, setState] = useState<TuyaAcState | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [isSceneModalOpen, setIsSceneModalOpen] = useState(false);
  const [sceneModalMode, setSceneModalMode] = useState<'create' | 'edit' | 'duplicate'>('create');
  const [sceneForm, setSceneForm] = useState<SceneFormState>({ ...DEFAULT_SCENE_FORM });
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const sendingRef = useRef(false);

  const showStatus = (type: 'success' | 'error' | 'info', text: string) => {
    setStatusMsg({ type, text });
    setTimeout(() => {
      setStatusMsg(prev => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const fetchStatus = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/iot/tuya-ac', { cache: 'no-store' });
      const data = await res.json();
      if (data.success && data.state) {
        setState(data.state);
        if (Array.isArray(data.presets)) setPresets(data.presets);
      } else if (!silent) {
        showStatus('error', data.error || 'No se pudo consultar el Aire Portátil en Tuya Cloud.');
      }
    } catch (e: any) {
      if (!silent) showStatus('error', e.message || 'Error de red consultando Tuya Cloud.');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus(false);
    const interval = setInterval(() => {
      if (!sendingRef.current) {
        fetchStatus(true);
      }
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  const sendProperties = async (properties: Record<string, any>, successLabel?: string) => {
    setSending(true);
    sendingRef.current = true;
    try {
      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_properties', properties }),
      });
      const data = await res.json();
      if (data.success && data.state) {
        setState(data.state);
        showStatus('success', successLabel || 'Comando aplicado correctamente al Aire Portátil.');
      } else {
        showStatus('error', data.error || 'Tuya rechazó el comando.');
      }
    } catch (e: any) {
      showStatus('error', e.message || 'Error enviando comando.');
    } finally {
      setSending(false);
      sendingRef.current = false;
    }
  };

  const handleSelectMode = (mode: TuyaAcMode) => {
    if (!state) return;
    const label = MODE_OPTIONS.find(m => m.id === mode)?.label || mode;
    if (!state.power) {
      sendProperties({ Power: true, mode }, `Aire encendido directamente en modo ${label}.`);
    } else {
      sendProperties({ mode }, `Modo cambiado a ${label}.`);
    }
  };

  const handleTempChange = (nextTemp: number) => {
    const clamped = Math.min(31, Math.max(16, Math.round(nextTemp)));
    sendProperties({ temp_set: clamped }, `Temperatura objetivo ajustada a ${clamped}°C.`);
  };

  const handleLiveTimer = (minutes: number) => {
    if (!state) return;
    const cleanMins = Math.min(1440, Math.max(0, Math.round(minutes)));
    if (state.power) {
      sendProperties(
        { TimerOff: cleanMins },
        cleanMins > 0
          ? `Temporizador de apagado automático configurado en ${formatTimerLabel(cleanMins)}.`
          : 'Temporizador de apagado cancelado.'
      );
    } else {
      sendProperties(
        { TimerOn: cleanMins },
        cleanMins > 0
          ? `Temporizador de encendido automático configurado en ${formatTimerLabel(cleanMins)}.`
          : 'Temporizador de encendido cancelado.'
      );
    }
  };

  const handleSeedPresets = async () => {
    setSeeding(true);
    try {
      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'seed_presets' }),
      });
      const data = await res.json();
      if (data.success) {
        setPresets(data.presets || []);
        showStatus(
          'success',
          data.insertedCount > 0
            ? `Se crearon ${data.insertedCount} escenas base. Ya podés elegirlas en Automatización Climática.`
            : 'Las escenas base ya estaban creadas.'
        );
      } else {
        showStatus('error', data.error || 'No se pudieron generar las escenas.');
      }
    } catch (e: any) {
      showStatus('error', e.message);
    } finally {
      setSeeding(false);
    }
  };

  const openCreateSceneModal = () => {
    setSceneModalMode('create');
    setSceneForm({ ...DEFAULT_SCENE_FORM });
    setIsSceneModalOpen(true);
  };

  const openPresetInModal = (preset: any, mode: 'edit' | 'duplicate') => {
    const props = parseTuyaPresetProps(preset.hex_code) || {};
    const power = props.Power !== false;
    const parsedMode: TuyaAcMode =
      props.mode === 'cold' || props.mode === 'hot' || props.mode === 'wet' || props.mode === 'wind'
        ? props.mode
        : 'cold';
    const parsedFan: TuyaFanSpeed | 'keep' =
      props.windspeed === 'low' || props.windspeed === 'med' || props.windspeed === 'high'
        ? props.windspeed
        : 'keep';
    const windshakeH: TriStateToggle =
      props.windshakeH === true ? 'on' : props.windshakeH === false ? 'off' : 'keep';
    const sleepingMode: TriStateToggle =
      props.Sleeping_mode === true ? 'on' : props.Sleeping_mode === false ? 'off' : 'keep';
    const timerMinutes = power
      ? Number(props.TimerOff || 0) || 0
      : Number(props.TimerOn || 0) || 0;

    setSceneModalMode(mode);
    setSceneForm({
      id: mode === 'edit' ? preset.id : '',
      name: mode === 'edit' ? preset.name || '' : `${preset.name || 'Escena'} (Copia)`,
      power,
      mode: parsedMode,
      tempSet: typeof props.temp_set === 'number' ? props.temp_set : 24,
      windspeed: parsedFan,
      windshakeH,
      sleepingMode,
      timerMinutes,
    });
    setIsSceneModalOpen(true);
  };

  const copyLiveStateToSceneForm = () => {
    if (!state) return;
    setSceneForm(prev => ({
      ...prev,
      power: true,
      mode: state.mode,
      tempSet: state.tempSet,
      windspeed: state.windspeed,
      windshakeH: state.windshakeH ? 'on' : 'off',
      sleepingMode: state.sleepingMode ? 'on' : 'off',
      timerMinutes: state.timerOff || 0,
    }));
  };

  const handleSaveScene = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalName = sceneForm.name.trim() || generateSceneAutoName(sceneForm);
    const props = buildSceneProperties(sceneForm);

    setSavingPreset(true);
    try {
      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_preset',
          id: sceneModalMode === 'edit' && sceneForm.id ? sceneForm.id : undefined,
          name: finalName,
          properties: props,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setPresets(data.presets || []);
        setIsSceneModalOpen(false);
        showStatus(
          'success',
          sceneModalMode === 'edit'
            ? `Escena "${finalName}" actualizada correctamente.`
            : `Escena "${finalName}" guardada y lista para usar en Automatización Climática.`
        );
      } else {
        showStatus('error', data.error || 'Error guardando escena.');
      }
    } catch (e: any) {
      showStatus('error', e.message);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleRunPreset = async (preset: any) => {
    setSending(true);
    sendingRef.current = true;
    try {
      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_preset', commandId: preset.id }),
      });
      const data = await res.json();
      if (data.success && data.state) {
        setState(data.state);
        showStatus('success', `Escena ejecutada: ${preset.name}`);
      } else {
        showStatus('error', data.error || 'Error ejecutando escena.');
      }
    } catch (e: any) {
      showStatus('error', e.message);
    } finally {
      setSending(false);
      sendingRef.current = false;
    }
  };

  const handleDeletePreset = async (id: string) => {
    if (!confirm('¿Eliminar esta escena Wi-Fi? Si está vinculada a una regla, quitala primero de la regla.')) return;
    try {
      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_preset', id }),
      });
      const data = await res.json();
      if (data.success) {
        setPresets(data.presets || []);
        showStatus('info', 'Escena eliminada.');
      } else {
        showStatus('error', data.error || 'No se pudo eliminar (verificá que no esté usada por una regla activa).');
      }
    } catch (e: any) {
      showStatus('error', e.message);
    }
  };

  if (loading && !state) {
    return (
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-10 text-center text-neutral-400">
        <Loader2 className="w-8 h-8 animate-spin mx-auto mb-3 text-cyan-400" />
        Conectando con SmartLife / Tuya Cloud (Central Europe)...
      </div>
    );
  }

  const tempControlsDisabled = sending || !state || state.mode === 'wet' || state.mode === 'wind';
  const activeLiveTimer = state?.power ? (state.timerOff || 0) : (state?.timerOn || 0);
  const modalPreviewProps = buildSceneProperties(sceneForm);

  return (
    <div className="space-y-6">
      {/* ALERTAS DE FALLA / TANQUE LLENO */}
      {state && (state.waterFull || state.sensorErrors.length > 0) && (
        <div className="bg-red-950/60 border border-red-600/70 rounded-xl p-4 flex items-start gap-3 text-red-200 shadow-lg">
          <AlertTriangle className="w-6 h-6 text-red-400 shrink-0 mt-0.5" />
          <div className="text-sm space-y-1">
            <div className="font-bold text-red-300">Alerta de Protección del Aire Portátil</div>
            {state.waterFull && (
              <p>El depósito de condensación está lleno (warter_full). Vaciá el tanque de agua para que pueda operar normalmente.</p>
            )}
            {state.sensorErrors.map(err => (
              <p key={err}>{err}</p>
            ))}
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          className={`p-3 rounded-xl border text-sm flex items-center gap-2 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-200'
              : statusMsg.type === 'error'
              ? 'bg-red-950/50 border-red-700/60 text-red-200'
              : 'bg-blue-950/50 border-blue-700/60 text-blue-200'
          }`}
        >
          {statusMsg.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* CABECERA PRINCIPAL Y ENCENDIDO */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Snowflake className="w-5 h-5 text-cyan-400" />
                {state?.name || 'Aire Acondicionado Portátil'}
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                  state?.online
                    ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50'
                    : 'bg-red-950/60 text-red-300 border-red-700/50'
                }`}
              >
                {state?.online ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                {state?.online ? 'Online en SmartLife Wi-Fi' : 'Desconectado'}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  state?.power
                    ? 'bg-cyan-950/70 text-cyan-300 border-cyan-600/60'
                    : 'bg-neutral-800 text-neutral-400 border-neutral-700'
                }`}
              >
                {state?.power ? 'ENCENDIDO' : 'APAGADO'}
              </span>
            </div>
            <p className="text-xs text-neutral-400">
              Control directo por modo sin depender del botón único IR • ID:{' '}
              <span className="font-mono text-neutral-300">{state?.deviceId || '—'}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* TEMPERATURA AMBIENTE DEL EQUIPO */}
            <div className="bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-2 flex items-center gap-2.5">
              <Thermometer className="w-5 h-5 text-amber-400" />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-neutral-500">Temp. Equipo</div>
                <div className="text-lg font-bold text-white leading-tight">
                  {state?.tempCurrent !== null && state?.tempCurrent !== undefined ? `${state.tempCurrent}°C` : '--'}
                </div>
              </div>
            </div>

            <button
              onClick={() => fetchStatus(false)}
              disabled={sending}
              className="px-3 py-2.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-xl text-sm flex items-center gap-1.5 border border-neutral-700 transition-colors"
              title="Actualizar estado desde Tuya Cloud"
            >
              <RefreshCw className={`w-4 h-4 ${sending ? 'animate-spin' : ''}`} />
              Actualizar
            </button>

            <button
              onClick={() =>
                state &&
                sendProperties(
                  { Power: !state.power },
                  !state.power ? 'Aire Portátil encendido.' : 'Aire Portátil apagado.'
                )
              }
              disabled={sending || !state}
              className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 transition-all shadow-lg disabled:opacity-50 ${
                state?.power
                  ? 'bg-red-600 hover:bg-red-500 text-white shadow-red-950/50'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-950/50'
              }`}
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
              {state?.power ? 'Apagar Aire' : 'Encender Aire'}
            </button>
          </div>
        </div>
      </div>

      {/* PANEL PRINCIPAL: MODOS DIRECTOS + TEMPERATURA + VELOCIDAD */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* MODOS DIRECTOS */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 shadow-lg space-y-4">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-300">
              Selector Directo de Modo
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              Cambia directo al modo elegido (si está apagado, lo enciende automáticamente).
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {MODE_OPTIONS.map(opt => {
              const Icon = opt.icon;
              const isSelected = state?.mode === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => handleSelectMode(opt.id)}
                  disabled={sending || !state}
                  className={`p-3.5 rounded-xl border text-left transition-all flex flex-col gap-2 disabled:opacity-50 ${
                    isSelected
                      ? opt.activeClass
                      : 'bg-neutral-950/70 border-neutral-800 text-neutral-300 hover:bg-neutral-800/70 hover:border-neutral-700'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <Icon className="w-5 h-5" />
                    {isSelected && (
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-black/30">
                        Activo
                      </span>
                    )}
                  </div>
                  <div>
                    <div className="font-semibold text-sm">{opt.label}</div>
                    <div className="text-[11px] opacity-75 leading-snug mt-0.5">{opt.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* TEMPERATURA OBJETIVO */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 shadow-lg flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-300">
              Temperatura Objetivo (16°C – 31°C)
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              {state?.mode === 'wet' || state?.mode === 'wind'
                ? 'En Deshumidificar o Ventilador el equipo trabaja sin termostato de °C.'
                : 'Aplica al instante en modos Frío y Calor.'}
            </p>
          </div>

          <div className="flex items-center justify-center gap-5 py-2">
            <button
              onClick={() => state && handleTempChange(state.tempSet - 1)}
              disabled={tempControlsDisabled || (state?.tempSet ?? 24) <= 16}
              className="w-12 h-12 rounded-xl bg-neutral-950 border border-neutral-700 hover:bg-neutral-800 disabled:opacity-40 flex items-center justify-center text-white transition-colors"
              aria-label="Bajar temperatura"
            >
              <Minus className="w-5 h-5" />
            </button>

            <div className="text-center min-w-[90px]">
              <div className="text-4xl font-extrabold text-white tracking-tight">
                {state?.tempSet ?? '--'}°C
              </div>
              <div className="text-[11px] text-neutral-500 mt-0.5">Seteo actual</div>
            </div>

            <button
              onClick={() => state && handleTempChange(state.tempSet + 1)}
              disabled={tempControlsDisabled || (state?.tempSet ?? 24) >= 31}
              className="w-12 h-12 rounded-xl bg-neutral-950 border border-neutral-700 hover:bg-neutral-800 disabled:opacity-40 flex items-center justify-center text-white transition-colors"
              aria-label="Subir temperatura"
            >
              <Plus className="w-5 h-5" />
            </button>
          </div>

          <div className="flex flex-wrap justify-center gap-2">
            {QUICK_TEMPS.map(t => (
              <button
                key={t}
                onClick={() => handleTempChange(t)}
                disabled={tempControlsDisabled}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-40 ${
                  state?.tempSet === t
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                }`}
              >
                {t}°C
              </button>
            ))}
          </div>
        </div>

        {/* VELOCIDAD, CONFORT Y TEMPORIZADOR */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 shadow-lg space-y-4">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-300">
              Velocidad, Confort &amp; Timer
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              Control de turbina, oscilación, modo nocturno y temporizador.
            </p>
          </div>

          <div>
            <span className="text-xs text-neutral-400 block mb-2">Velocidad de Ventilación</span>
            <div className="grid grid-cols-3 gap-2">
              {FAN_OPTIONS.map(fan => {
                const isSelected = state?.windspeed === fan.id;
                return (
                  <button
                    key={fan.id}
                    onClick={() => sendProperties({ windspeed: fan.id }, `Velocidad ajustada a ${fan.label}.`)}
                    disabled={sending || !state}
                    className={`py-2.5 px-3 rounded-lg border text-xs font-semibold transition-all disabled:opacity-50 ${
                      isSelected
                        ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {fan.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              onClick={() =>
                state &&
                sendProperties(
                  { windshakeH: !state.windshakeH },
                  !state.windshakeH ? 'Oscilación activada.' : 'Oscilación desactivada.'
                )
              }
              disabled={sending || !state}
              className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 disabled:opacity-50 ${
                state?.windshakeH
                  ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                  : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              <MoveHorizontal className="w-4 h-4 shrink-0" />
              <div>
                <div className="text-xs font-semibold">Oscilación</div>
                <div className="text-[10px] opacity-75">{state?.windshakeH ? 'Activada' : 'Apagada'}</div>
              </div>
            </button>

            <button
              onClick={() =>
                state &&
                sendProperties(
                  { Sleeping_mode: !state.sleepingMode },
                  !state.sleepingMode ? 'Modo Sleep activado.' : 'Modo Sleep desactivado.'
                )
              }
              disabled={sending || !state}
              className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 disabled:opacity-50 ${
                state?.sleepingMode
                  ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                  : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              <Moon className="w-4 h-4 shrink-0" />
              <div>
                <div className="text-xs font-semibold">Modo Sleep</div>
                <div className="text-[10px] opacity-75">{state?.sleepingMode ? 'Activado' : 'Apagado'}</div>
              </div>
            </button>
          </div>

          {/* TEMPORIZADOR EN VIVO (TimerOff si encendido / TimerOn si apagado) */}
          <div className="pt-1 border-t border-neutral-800/80">
            <div className="flex items-center justify-between text-xs text-neutral-400 mb-2">
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-400" />
                {state?.power ? 'Timer Auto-Apagado' : 'Timer Auto-Encendido'}
              </span>
              <span className="font-mono text-[11px] text-amber-300">
                {formatTimerLabel(activeLiveTimer)}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {TIMER_PRESETS.map(tp => {
                const isActive = activeLiveTimer === tp.minutes;
                return (
                  <button
                    key={tp.minutes}
                    onClick={() => handleLiveTimer(tp.minutes)}
                    disabled={sending || !state}
                    className={`py-1.5 rounded-lg border text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                      isActive
                        ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {tp.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ESCENAS PARA AUTOMATIZACIÓN CLIMÁTICA */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-neutral-800 pb-4">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-400" />
              Escenas Wi-Fi para Automatización Climática &amp; VPD
            </h3>
            <p className="text-xs text-neutral-400 mt-1">
              Configurá escenas con todos los parámetros (encendido/apagado, modo, temperatura, turbina, oscilación, sleep y timer) aunque el equipo esté apagado, y usalas en{' '}
              <strong className="text-emerald-400">Automatización Climática &amp; VPD</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={handleSeedPresets}
              disabled={seeding}
              className="px-3.5 py-2 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 disabled:opacity-50 text-cyan-300 rounded-lg text-xs font-medium flex items-center gap-1.5"
            >
              {seeding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              Generar Escenas Base
            </button>

            <button
              onClick={openCreateSceneModal}
              className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-sm font-semibold flex items-center gap-2 shadow-md"
            >
              <Plus className="w-4 h-4" />
              Nueva Escena Personalizada
            </button>
          </div>
        </div>

        {/* LISTA DE ESCENAS GUARDADAS */}
        {presets.length === 0 ? (
          <div className="p-8 text-center text-neutral-500 border border-dashed border-neutral-800 rounded-xl text-sm">
            Todavía no hay escenas Wi-Fi guardadas. Presioná{' '}
            <strong className="text-cyan-400">&quot;+ Nueva Escena Personalizada&quot;</strong> o{' '}
            <strong className="text-cyan-300">&quot;Generar Escenas Base&quot;</strong>.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {presets.map(preset => {
              const props = parseTuyaPresetProps(preset.hex_code) || {};
              const isOff = props.Power === false;
              const modeLabel =
                MODE_OPTIONS.find(m => m.id === props.mode)?.label || (isOff ? 'Apagado' : 'Encendido');

              return (
                <div
                  key={preset.id}
                  className="bg-neutral-950 border border-neutral-800 rounded-xl p-4 flex flex-col justify-between gap-3 hover:border-neutral-700 transition-colors"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="font-semibold text-sm text-white leading-snug">{preset.name}</h4>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 border ${
                          isOff
                            ? 'bg-neutral-800 text-neutral-400 border-neutral-700'
                            : 'bg-cyan-950/70 text-cyan-300 border-cyan-700/50'
                        }`}
                      >
                        {isOff ? 'OFF' : 'ON • WI-FI'}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      <span className="text-[11px] px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-200 font-medium">
                        {modeLabel}
                      </span>
                      {typeof props.temp_set === 'number' && !isOff && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-cyan-300 font-mono">
                          {props.temp_set}°C
                        </span>
                      )}
                      {props.windspeed && !isOff && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
                          Vel: {FAN_OPTIONS.find(f => f.id === props.windspeed)?.label || props.windspeed}
                        </span>
                      )}
                      {typeof props.windshakeH === 'boolean' && !isOff && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-blue-950/40 border border-blue-800/50 text-blue-300">
                          Oscilación: {props.windshakeH ? 'ON' : 'OFF'}
                        </span>
                      )}
                      {typeof props.Sleeping_mode === 'boolean' && !isOff && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-indigo-950/40 border border-indigo-800/50 text-indigo-300">
                          Sleep: {props.Sleeping_mode ? 'ON' : 'OFF'}
                        </span>
                      )}
                      {typeof props.TimerOff === 'number' && props.TimerOff > 0 && !isOff && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-amber-950/40 border border-amber-800/50 text-amber-300">
                          Apagar en {formatTimerLabel(props.TimerOff)}
                        </span>
                      )}
                      {typeof props.TimerOn === 'number' && props.TimerOn > 0 && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/50 text-emerald-300">
                          Encender en {formatTimerLabel(props.TimerOn)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 pt-2.5 border-t border-neutral-800/80">
                    <button
                      onClick={() => handleRunPreset(preset)}
                      disabled={sending}
                      className="flex-1 py-1.5 px-3 bg-cyan-600/20 hover:bg-cyan-600/35 border border-cyan-600/50 text-cyan-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Probar
                    </button>
                    <button
                      onClick={() => openPresetInModal(preset, 'edit')}
                      className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-400 hover:text-blue-400 transition-colors"
                      title="Editar parámetros de esta escena"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => openPresetInModal(preset, 'duplicate')}
                      className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-400 hover:text-emerald-400 transition-colors"
                      title="Duplicar como nueva escena"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeletePreset(preset.id)}
                      className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-400 hover:text-red-400 transition-colors"
                      title="Eliminar escena"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* MODAL CONSTRUCTOR / EDITOR COMPLETO DE ESCENAS */}
      {isSceneModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveScene}
            className="bg-neutral-900 border border-neutral-700 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden my-8"
          >
            {/* MODAL HEADER */}
            <div className="flex items-center justify-between px-6 py-4 bg-neutral-950 border-b border-neutral-800">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <SlidersHorizontal className="w-5 h-5 text-cyan-400" />
                  {sceneModalMode === 'edit'
                    ? 'Editar Escena Wi-Fi'
                    : sceneModalMode === 'duplicate'
                    ? 'Duplicar Escena Wi-Fi'
                    : 'Nueva Escena Wi-Fi Personalizada'}
                </h3>
                <p className="text-xs text-neutral-400 mt-0.5">
                  Configurá todos los parámetros sin encender el equipo físico.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSceneModalOpen(false)}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
              {/* NOMBRE + AUTO-NOMBRAR + COPIAR DE EQUIPO */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300">
                    Nombre de la Escena
                  </label>
                  <div className="flex items-center gap-2">
                    {state && (
                      <button
                        type="button"
                        onClick={copyLiveStateToSceneForm}
                        className="text-[11px] px-2.5 py-1 rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700"
                      >
                        Copiar parámetros actuales del equipo
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSceneForm(prev => ({ ...prev, name: generateSceneAutoName(prev) }))}
                      className="text-[11px] px-2.5 py-1 rounded-md bg-cyan-950/70 hover:bg-cyan-900/70 text-cyan-300 border border-cyan-700/50 flex items-center gap-1"
                    >
                      <Wand2 className="w-3 h-3" />
                      Auto-nombrar
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={sceneForm.name}
                  onChange={e => setSceneForm({ ...sceneForm, name: e.target.value })}
                  placeholder={generateSceneAutoName(sceneForm)}
                  className="w-full bg-neutral-950 border border-neutral-700 rounded-xl px-4 py-2.5 text-sm text-white placeholder-neutral-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              {/* ACCIÓN PRINCIPAL: ENCENDER vs APAGAR */}
              <div className="space-y-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 block">
                  1. Acción Principal
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setSceneForm(prev => ({ ...prev, power: true }))}
                    className={`p-3 rounded-xl border text-sm font-bold flex items-center justify-center gap-2 transition-all ${
                      sceneForm.power
                        ? 'bg-emerald-600/20 border-emerald-500 text-emerald-200'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    <Power className="w-4 h-4" />
                    Encender y Aplicar Parámetros
                  </button>
                  <button
                    type="button"
                    onClick={() => setSceneForm(prev => ({ ...prev, power: false, timerMinutes: 0 }))}
                    className={`p-3 rounded-xl border text-sm font-bold flex items-center justify-center gap-2 transition-all ${
                      !sceneForm.power
                        ? 'bg-red-600/20 border-red-500 text-red-200'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    <Power className="w-4 h-4" />
                    Apagar Equipo
                  </button>
                </div>
              </div>

              {sceneForm.power ? (
                <>
                  {/* MODO DIRECTO */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 block">
                      2. Modo de Operación
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {MODE_OPTIONS.map(opt => {
                        const Icon = opt.icon;
                        const active = sceneForm.mode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSceneForm({ ...sceneForm, mode: opt.id })}
                            className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 ${
                              active
                                ? opt.activeClass
                                : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                            }`}
                          >
                            <Icon className="w-4 h-4 shrink-0" />
                            <span className="text-xs font-bold">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* TEMPERATURA OBJETIVO */}
                  <div className="bg-neutral-950/70 border border-neutral-800 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300">
                        3. Temperatura Objetivo (16°C – 31°C)
                      </label>
                      <span className="text-xl font-extrabold text-cyan-300 font-mono">
                        {sceneForm.mode === 'wet' || sceneForm.mode === 'wind' ? 'N/A' : `${sceneForm.tempSet}°C`}
                      </span>
                    </div>

                    {sceneForm.mode === 'wet' || sceneForm.mode === 'wind' ? (
                      <p className="text-xs text-neutral-500">
                        El modo {sceneForm.mode === 'wet' ? 'Deshumidificar' : 'Ventilador'} no usa termostato de temperatura.
                      </p>
                    ) : (
                      <>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              setSceneForm(prev => ({ ...prev, tempSet: Math.max(16, prev.tempSet - 1) }))
                            }
                            className="w-9 h-9 rounded-lg bg-neutral-900 border border-neutral-700 hover:bg-neutral-800 flex items-center justify-center text-white"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                          <input
                            type="range"
                            min={16}
                            max={31}
                            step={1}
                            value={sceneForm.tempSet}
                            onChange={e =>
                              setSceneForm({ ...sceneForm, tempSet: parseInt(e.target.value, 10) })
                            }
                            className="flex-1 accent-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setSceneForm(prev => ({ ...prev, tempSet: Math.min(31, prev.tempSet + 1) }))
                            }
                            className="w-9 h-9 rounded-lg bg-neutral-900 border border-neutral-700 hover:bg-neutral-800 flex items-center justify-center text-white"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {MODAL_QUICK_TEMPS.map(t => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setSceneForm({ ...sceneForm, tempSet: t })}
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                                sceneForm.tempSet === t
                                  ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200'
                                  : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                              }`}
                            >
                              {t}°C
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  {/* VELOCIDAD DE TURBINA */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 block">
                      4. Velocidad de Turbina
                    </label>
                    <div className="grid grid-cols-4 gap-2">
                      {[
                        { id: 'keep', label: 'Sin cambio' },
                        ...FAN_OPTIONS,
                      ].map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSceneForm({ ...sceneForm, windspeed: opt.id as any })}
                          className={`py-2 px-3 rounded-lg border text-xs font-semibold transition-all ${
                            sceneForm.windspeed === opt.id
                              ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                              : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* OSCILACIÓN Y MODO SLEEP */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                        <MoveHorizontal className="w-3.5 h-3.5 text-blue-400" />
                        Oscilación Horizontal
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'keep', label: 'No tocar' },
                            { id: 'on', label: 'Activar' },
                            { id: 'off', label: 'Apagar' },
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSceneForm({ ...sceneForm, windshakeH: opt.id })}
                            className={`py-2 rounded-lg border text-xs font-semibold ${
                              sceneForm.windshakeH === opt.id
                                ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                                : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                        <Moon className="w-3.5 h-3.5 text-indigo-400" />
                        Modo Sleep / Nocturno
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'keep', label: 'No tocar' },
                            { id: 'on', label: 'Activar' },
                            { id: 'off', label: 'Apagar' },
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSceneForm({ ...sceneForm, sleepingMode: opt.id })}
                            className={`py-2 rounded-lg border text-xs font-semibold ${
                              sceneForm.sleepingMode === opt.id
                                ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                                : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* TEMPORIZADOR DE APAGADO */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-400" />
                      5. Temporizador de Apagado Automático (Opcional)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      {TIMER_PRESETS.map(tp => (
                        <button
                          key={tp.minutes}
                          type="button"
                          onClick={() => setSceneForm({ ...sceneForm, timerMinutes: tp.minutes })}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                            sceneForm.timerMinutes === tp.minutes
                              ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                              : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                          }`}
                        >
                          {tp.minutes === 0 ? 'Sin timer' : tp.label}
                        </button>
                      ))}
                      <div className="flex items-center gap-1.5 ml-auto">
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={sceneForm.timerMinutes}
                          onChange={e =>
                            setSceneForm({
                              ...sceneForm,
                              timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                            })
                          }
                          className="w-20 bg-neutral-950 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                        />
                        <span className="text-xs text-neutral-500">min</span>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="bg-neutral-950/70 border border-neutral-800 rounded-xl p-4 space-y-3">
                  <p className="text-xs text-neutral-300">
                    Esta escena apagará completamente el Aire Portátil vía Wi-Fi (`Power: false`).
                  </p>
                  <div className="space-y-2 pt-2 border-t border-neutral-800/80">
                    <label className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-emerald-400" />
                      Timer de Re-encendido Automático (Opcional)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      {TIMER_PRESETS.map(tp => (
                        <button
                          key={tp.minutes}
                          type="button"
                          onClick={() => setSceneForm({ ...sceneForm, timerMinutes: tp.minutes })}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                            sceneForm.timerMinutes === tp.minutes
                              ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                              : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                          }`}
                        >
                          {tp.minutes === 0 ? 'Sin timer' : tp.label}
                        </button>
                      ))}
                      <div className="flex items-center gap-1.5 ml-auto">
                        <input
                          type="number"
                          min={0}
                          max={1440}
                          value={sceneForm.timerMinutes}
                          onChange={e =>
                            setSceneForm({
                              ...sceneForm,
                              timerMinutes: Math.min(1440, Math.max(0, parseInt(e.target.value || '0', 10) || 0)),
                            })
                          }
                          className="w-20 bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                        />
                        <span className="text-xs text-neutral-500">min</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* VISTA PREVIA DE PARÁMETROS A GUARDAR */}
              <div className="bg-cyan-950/25 border border-cyan-800/40 rounded-xl p-3 space-y-1">
                <div className="text-[11px] font-semibold text-cyan-300 uppercase tracking-wider">
                  Payload Wi-Fi que se ejecutará al disparar esta escena
                </div>
                <div className="font-mono text-xs text-neutral-200 break-all">
                  {JSON.stringify(modalPreviewProps)}
                </div>
              </div>
            </div>

            {/* MODAL FOOTER */}
            <div className="flex justify-end gap-3 px-6 py-4 bg-neutral-950 border-t border-neutral-800">
              <button
                type="button"
                onClick={() => setIsSceneModalOpen(false)}
                className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 rounded-lg text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingPreset}
                className="px-5 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-sm font-semibold flex items-center gap-2"
              >
                {savingPreset && <Loader2 className="w-4 h-4 animate-spin" />}
                {sceneModalMode === 'edit' ? 'Guardar Cambios' : 'Guardar Escena Wi-Fi'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
