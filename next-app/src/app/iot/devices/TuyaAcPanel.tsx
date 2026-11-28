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
  BookmarkPlus,
  Sparkles,
  CheckCircle2,
  Loader2,
  Clock,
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

function parseTuyaPresetProps(hexCode: string): Record<string, any> | null {
  try {
    if (!hexCode?.startsWith('TUYA:')) return null;
    return JSON.parse(hexCode.slice(5));
  } catch {
    return null;
  }
}

export default function TuyaAcPanel() {
  const [state, setState] = useState<TuyaAcState | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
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

  const handleSaveCurrentAsPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!state || !newPresetName.trim()) return;
    setSavingPreset(true);
    try {
      const props: Record<string, any> = state.power
        ? {
            Power: true,
            mode: state.mode,
            windspeed: state.windspeed,
            ...(state.mode === 'cold' || state.mode === 'hot' ? { temp_set: state.tempSet } : {}),
            ...(state.sleepingMode ? { Sleeping_mode: true } : {}),
            ...(state.windshakeH ? { windshakeH: true } : {}),
          }
        : { Power: false };

      const res = await fetch('/api/iot/tuya-ac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_preset',
          name: newPresetName.trim(),
          properties: props,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setPresets(data.presets || []);
        setNewPresetName('');
        showStatus('success', 'Escena guardada y disponible en Reglas de Automatización.');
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
              onClick={() => state && sendProperties({ Power: !state.power }, !state.power ? 'Aire Portátil encendido.' : 'Aire Portátil apagado.')}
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

        {/* VELOCIDAD Y EXTRAS */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 shadow-lg space-y-4">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-300">
              Velocidad de Turbina & Confort
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              Control de flujo de aire, oscilación y modo nocturno.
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

          <div className="grid grid-cols-2 gap-2.5 pt-1">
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

          {(state?.timerOn || 0) > 0 || (state?.timerOff || 0) > 0 ? (
            <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>
                Timer activo en equipo:{' '}
                {state?.timerOn ? `Encender en ${state.timerOn}m ` : ''}
                {state?.timerOff ? `Apagar en ${state.timerOff}m` : ''}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {/* ESCENAS PARA AUTOMATIZACIÓN CLIMÁTICA */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 shadow-xl space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-neutral-800 pb-4">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-400" />
              Escenas Wi-Fi para Automatización Climática & VPD
            </h3>
            <p className="text-xs text-neutral-400 mt-1">
              Cada escena guardada acá aparece automáticamente en el selector de la pestaña{' '}
              <strong className="text-emerald-400">Automatización Climática &amp; VPD</strong> para que las reglas disparen Frío, Calor, Deshumidificar o Apagado sin usar IR.
            </p>
          </div>

          <button
            onClick={handleSeedPresets}
            disabled={seeding}
            className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-sm font-medium flex items-center gap-2 shrink-0 shadow-md"
          >
            {seeding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            Generar Escenas Base (Frío / Calor / Deshum / Apagar)
          </button>
        </div>

        {/* GUARDAR ESTADO ACTUAL COMO ESCENA */}
        <form onSubmit={handleSaveCurrentAsPreset} className="flex flex-col sm:flex-row gap-3 bg-neutral-950/60 border border-neutral-800 rounded-xl p-3.5">
          <div className="flex-1">
            <input
              type="text"
              value={newPresetName}
              onChange={e => setNewPresetName(e.target.value)}
              placeholder="Nombre de nueva escena (ej: Aire Portátil — Frío Fuerte 22°C)..."
              className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={savingPreset || !newPresetName.trim() || !state}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-sm font-medium flex items-center justify-center gap-2 shrink-0"
          >
            <BookmarkPlus className="w-4 h-4" />
            {savingPreset ? 'Guardando...' : 'Guardar Estado Actual como Escena'}
          </button>
        </form>

        {/* LISTA DE ESCENAS GUARDADAS */}
        {presets.length === 0 ? (
          <div className="p-8 text-center text-neutral-500 border border-dashed border-neutral-800 rounded-xl text-sm">
            Todavía no hay escenas Wi-Fi guardadas. Presioná{' '}
            <strong className="text-cyan-400">&quot;Generar Escenas Base&quot;</strong> para crear las 5 escenas principales al instante.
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
                        {isOff ? 'OFF' : 'WI-FI'}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      <span className="text-[11px] px-2 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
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
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-800/80">
                    <button
                      onClick={() => handleRunPreset(preset)}
                      disabled={sending}
                      className="flex-1 py-1.5 px-3 bg-cyan-600/20 hover:bg-cyan-600/35 border border-cyan-600/50 text-cyan-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Probar Ahora
                    </button>
                    <button
                      onClick={() => handleDeletePreset(preset.id)}
                      className="p-1.5 text-neutral-500 hover:text-red-400 transition-colors"
                      title="Eliminar escena"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
