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
  CheckCircle2,
  Loader2,
  Clock,
} from 'lucide-react';
import type { TuyaAcMode, TuyaFanSpeed, TuyaAcState } from '@/lib/iot/tuyaClient';

interface TuyaAcPanelProps {
  onStateChanged?: () => void;
}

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
    desc: 'Compresor frío',
    icon: Snowflake,
    activeClass: 'bg-cyan-600/25 border-cyan-500 text-cyan-200 shadow-lg shadow-cyan-950/50',
  },
  {
    id: 'hot',
    label: 'Calor',
    desc: 'Bomba de calor',
    icon: Flame,
    activeClass: 'bg-orange-600/25 border-orange-500 text-orange-200 shadow-lg shadow-orange-950/50',
  },
  {
    id: 'wet',
    label: 'Deshumidificar',
    desc: 'Secado de aire',
    icon: Droplets,
    activeClass: 'bg-blue-600/25 border-blue-500 text-blue-200 shadow-lg shadow-blue-950/50',
  },
  {
    id: 'wind',
    label: 'Ventilador',
    desc: 'Solo turbina',
    icon: Wind,
    activeClass: 'bg-emerald-600/25 border-emerald-500 text-emerald-200 shadow-lg shadow-emerald-950/50',
  },
];

const FAN_OPTIONS: Array<{ id: TuyaFanSpeed; label: string }> = [
  { id: 'low', label: 'Baja' },
  { id: 'med', label: 'Media' },
  { id: 'high', label: 'Alta' },
];

const QUICK_TEMPS = [16, 18, 20, 22, 24, 26, 31];
const TIMER_PRESETS = [
  { minutes: 0, label: 'Off' },
  { minutes: 30, label: '30m' },
  { minutes: 60, label: '1h' },
  { minutes: 120, label: '2h' },
  { minutes: 240, label: '4h' },
];

function formatTimerLabel(minutes: number): string {
  if (minutes <= 0) return 'Desactivado';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export default function TuyaAcPanel({ onStateChanged }: TuyaAcPanelProps) {
  const [state, setState] = useState<TuyaAcState | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const sendingRef = useRef(false);

  const showStatus = (type: 'success' | 'error', text: string) => {
    setStatusMsg({ type, text });
    setTimeout(() => {
      setStatusMsg(prev => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const fetchStatus = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/iot/tuya-ac', { cache: 'no-store' });
      const data = await res.json();
      if (data.success && data.state) {
        setState(data.state);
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
        showStatus('success', successLabel || 'Comando enviado al Aire Portátil.');
        onStateChanged?.();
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
      sendProperties({ Power: true, mode }, `Aire encendido directo en modo ${label}.`);
    } else {
      sendProperties({ mode }, `Modo cambiado a ${label}.`);
    }
  };

  const handleTempChange = (nextTemp: number) => {
    const clamped = Math.min(31, Math.max(16, Math.round(nextTemp)));
    sendProperties({ temp_set: clamped }, `Corte interno del aire ajustado a ${clamped}°C.`);
  };

  const handleLiveTimer = (minutes: number) => {
    if (!state) return;
    const cleanMins = Math.min(1440, Math.max(0, Math.round(minutes)));
    if (state.power) {
      sendProperties(
        { TimerOff: cleanMins },
        cleanMins > 0
          ? `Timer de apagado fijado en ${formatTimerLabel(cleanMins)}.`
          : 'Timer de apagado cancelado.'
      );
    } else {
      sendProperties(
        { TimerOn: cleanMins },
        cleanMins > 0
          ? `Timer de encendido fijado en ${formatTimerLabel(cleanMins)}.`
          : 'Timer de encendido cancelado.'
      );
    }
  };

  if (loading && !state) {
    return (
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-center text-neutral-400 text-sm">
        <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-cyan-400" />
        Conectando con Aire Portátil Wi-Fi (SmartLife / Tuya)...
      </div>
    );
  }

  const tempControlsDisabled = sending || !state || state.mode === 'wet' || state.mode === 'wind';
  const activeLiveTimer = state?.power ? (state.timerOff || 0) : (state?.timerOn || 0);

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 shadow-xl space-y-4">
      {/* ALERTAS DE FALLA / TANQUE LLENO */}
      {state && (state.waterFull || state.sensorErrors.length > 0) && (
        <div className="bg-red-950/60 border border-red-600/70 rounded-xl p-3.5 flex items-start gap-3 text-red-200">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <div className="font-bold text-red-300">Alerta de Protección del Aire Portátil</div>
            {state.waterFull && (
              <p>Depósito de agua lleno (warter_full). Vaciá el tanque para que pueda operar normalmente.</p>
            )}
            {state.sensorErrors.map(err => (
              <p key={err}>{err}</p>
            ))}
          </div>
        </div>
      )}

      {/* CABECERA COMPACTA DEL EQUIPO */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-neutral-800 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Snowflake className="w-4 h-4 text-cyan-400" />
              Control en Vivo: Aire Portátil Wi-Fi (SmartLife / Tuya)
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                state?.online
                  ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50'
                  : 'bg-red-950/60 text-red-300 border-red-700/50'
              }`}
            >
              {state?.online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {state?.online ? 'Online' : 'Desconectado'}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                state?.power
                  ? 'bg-cyan-950/70 text-cyan-300 border-cyan-600/60'
                  : 'bg-neutral-800 text-neutral-400 border-neutral-700'
              }`}
            >
              {state?.power ? 'ENCENDIDO' : 'APAGADO'}
            </span>
          </div>
          <p className="text-xs text-neutral-400 mt-0.5">
            Control manual directo de todas las funciones del aire (las reglas automáticas abajo usan exclusivamente el Shelly H&amp;T).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-1.5 flex items-center gap-2"
            title="Lectura interna de referencia dentro de la carcasa del aire (no usada para automatización)"
          >
            <Thermometer className="w-4 h-4 text-neutral-400" />
            <div>
              <div className="text-[10px] uppercase tracking-wider text-neutral-500">Sensor Interno AC (Ref.)</div>
              <div className="text-sm font-bold text-neutral-200 leading-tight">
                {state?.tempCurrent !== null && state?.tempCurrent !== undefined ? `${state.tempCurrent}°C` : '--'}
              </div>
            </div>
          </div>

          <button
            onClick={() => fetchStatus(false)}
            disabled={sending}
            className="px-3 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-lg text-xs font-medium flex items-center gap-1.5 border border-neutral-700 transition-colors"
            title="Actualizar estado en vivo desde Tuya Cloud"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${sending ? 'animate-spin' : ''}`} />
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
            className={`px-4 py-2 rounded-lg font-bold text-xs flex items-center gap-1.5 transition-all shadow-md disabled:opacity-50 ${
              state?.power
                ? 'bg-red-600 hover:bg-red-500 text-white'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
            {state?.power ? 'Apagar' : 'Encender'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-200'
              : 'bg-red-950/50 border-red-700/60 text-red-200'
          }`}
        >
          {statusMsg.type === 'error' ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* 3 TARJETAS DE CONTROL EN VIVO */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 1. MODO DIRECTO */}
        <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-3">
          <div className="text-xs font-bold uppercase tracking-wider text-neutral-300">
            Modo Directo
          </div>
          <div className="grid grid-cols-2 gap-2">
            {MODE_OPTIONS.map(opt => {
              const Icon = opt.icon;
              const isSelected = state?.mode === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => handleSelectMode(opt.id)}
                  disabled={sending || !state}
                  className={`p-2.5 rounded-lg border text-left transition-all flex items-center gap-2 disabled:opacity-50 ${
                    isSelected
                      ? opt.activeClass
                      : 'bg-neutral-900 border-neutral-800 text-neutral-300 hover:bg-neutral-800'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-xs truncate">{opt.label}</div>
                    <div className="text-[10px] opacity-75 truncate">{opt.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. SETEO INTERNO DEL EQUIPO */}
        <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-neutral-300">
              Corte Interno del Aire (16° – 31°C)
            </div>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              {state?.mode === 'wet' || state?.mode === 'wind'
                ? 'Deshumidificar / Ventilador operan sin termostato.'
                : 'Usá 16°C (Frío) o 31°C (Calor) para que mande el Shelly H&T sin cortes.'}
            </p>
          </div>

          <div className="flex items-center justify-center gap-4">
            <button
              onClick={() => state && handleTempChange(state.tempSet - 1)}
              disabled={tempControlsDisabled || (state?.tempSet ?? 24) <= 16}
              className="w-10 h-10 rounded-lg bg-neutral-900 border border-neutral-700 hover:bg-neutral-800 disabled:opacity-40 flex items-center justify-center text-white"
              aria-label="Bajar temperatura"
            >
              <Minus className="w-4 h-4" />
            </button>

            <div className="text-center min-w-[72px]">
              <div className="text-3xl font-extrabold text-white">{state?.tempSet ?? '--'}°C</div>
            </div>

            <button
              onClick={() => state && handleTempChange(state.tempSet + 1)}
              disabled={tempControlsDisabled || (state?.tempSet ?? 24) >= 31}
              className="w-10 h-10 rounded-lg bg-neutral-900 border border-neutral-700 hover:bg-neutral-800 disabled:opacity-40 flex items-center justify-center text-white"
              aria-label="Subir temperatura"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap justify-center gap-1.5">
            {QUICK_TEMPS.map(t => (
              <button
                key={t}
                onClick={() => handleTempChange(t)}
                disabled={tempControlsDisabled}
                className={`px-2 py-1 rounded text-[11px] font-semibold border transition-colors disabled:opacity-40 ${
                  state?.tempSet === t
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                }`}
              >
                {t}°
              </button>
            ))}
          </div>
        </div>

        {/* 3. VELOCIDAD, CONFORT Y TIMER */}
        <div className="bg-neutral-950/60 border border-neutral-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-300">
              Turbina, Confort &amp; Timer
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {FAN_OPTIONS.map(fan => (
              <button
                key={fan.id}
                onClick={() => sendProperties({ windspeed: fan.id }, `Velocidad ajustada a ${fan.label}.`)}
                disabled={sending || !state}
                className={`py-2 rounded-lg border text-xs font-semibold transition-all disabled:opacity-50 ${
                  state?.windspeed === fan.id
                    ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                }`}
              >
                {fan.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() =>
                state &&
                sendProperties(
                  { windshakeH: !state.windshakeH },
                  !state.windshakeH ? 'Oscilación activada.' : 'Oscilación apagada.'
                )
              }
              disabled={sending || !state}
              className={`p-2 rounded-lg border text-left flex items-center gap-2 disabled:opacity-50 ${
                state?.windshakeH
                  ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                  : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
              <div className="text-[11px] font-semibold leading-tight">
                Oscilación
                <span className="block text-[10px] opacity-75">{state?.windshakeH ? 'ON' : 'OFF'}</span>
              </div>
            </button>

            <button
              onClick={() =>
                state &&
                sendProperties(
                  { Sleeping_mode: !state.sleepingMode },
                  !state.sleepingMode ? 'Modo Sleep activado.' : 'Modo Sleep apagado.'
                )
              }
              disabled={sending || !state}
              className={`p-2 rounded-lg border text-left flex items-center gap-2 disabled:opacity-50 ${
                state?.sleepingMode
                  ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                  : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              <Moon className="w-3.5 h-3.5 shrink-0" />
              <div className="text-[11px] font-semibold leading-tight">
                Modo Sleep
                <span className="block text-[10px] opacity-75">{state?.sleepingMode ? 'ON' : 'OFF'}</span>
              </div>
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between text-[11px] text-neutral-400 mb-1.5">
              <span className="flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-400" />
                {state?.power ? 'Auto-Apagado' : 'Auto-Encendido'}
              </span>
              <span className="font-mono text-amber-300">{formatTimerLabel(activeLiveTimer)}</span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {TIMER_PRESETS.map(tp => (
                <button
                  key={tp.minutes}
                  onClick={() => handleLiveTimer(tp.minutes)}
                  disabled={sending || !state}
                  className={`py-1 rounded border text-[11px] font-semibold disabled:opacity-50 ${
                    activeLiveTimer === tp.minutes
                      ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                      : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                  }`}
                >
                  {tp.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
