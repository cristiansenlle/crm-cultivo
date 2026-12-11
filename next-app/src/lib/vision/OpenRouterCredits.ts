import fs from 'fs';
import path from 'path';

export interface OpenRouterCreditStatus {
    available: boolean;
    total_credits_usd: number;
    total_usage_usd: number;
    remaining_usd: number;
    usage_daily_usd: number;
    usage_weekly_usd: number;
    usage_monthly_usd: number;
    low_balance_threshold_usd: number;
    critical_balance_threshold_usd: number;
    daily_spend_threshold_usd: number;
    alert_level: 'OK' | 'WARNING' | 'CRITICAL';
    alert_messages: string[];
    estimated_days_remaining: number | null;
    checked_at: string;
}

const CACHE_TTL_MS = 180 * 1000;
let cachedStatus: { ts: number; data: OpenRouterCreditStatus } | null = null;

function round4(n: number): number {
    return Number((Number.isFinite(n) ? n : 0).toFixed(4));
}

function getCooldownPath(): string {
    return fs.existsSync('/var/www/captures') || process.platform === 'linux'
        ? '/var/www/captures/crop_vision/vision_wa_cooldown.json'
        : path.join(process.cwd(), 'public', 'captures', 'vision_wa_cooldown.json');
}

export async function getOpenRouterCreditStatus(forceRefresh = false): Promise<OpenRouterCreditStatus> {
    const lowBalanceThreshold = Number(process.env.OPENROUTER_LOW_BALANCE_USD) || 2.0;
    const criticalBalanceThreshold = Number(process.env.OPENROUTER_CRITICAL_BALANCE_USD) || 1.0;
    const dailySpendThreshold = Number(process.env.OPENROUTER_DAILY_SPEND_ALERT_USD) || 0.5;

    if (!forceRefresh && cachedStatus && Date.now() - cachedStatus.ts < CACHE_TTL_MS) {
        return cachedStatus.data;
    }

    const apiKey = process.env.OPENROUTER_API_KEY || '';
    if (!apiKey) {
        return {
            available: false,
            total_credits_usd: 0,
            total_usage_usd: 0,
            remaining_usd: 0,
            usage_daily_usd: 0,
            usage_weekly_usd: 0,
            usage_monthly_usd: 0,
            low_balance_threshold_usd: lowBalanceThreshold,
            critical_balance_threshold_usd: criticalBalanceThreshold,
            daily_spend_threshold_usd: dailySpendThreshold,
            alert_level: 'WARNING',
            alert_messages: ['OPENROUTER_API_KEY no configurada en el servidor.'],
            estimated_days_remaining: null,
            checked_at: new Date().toISOString()
        };
    }

    try {
        const headers = { Authorization: `Bearer ${apiKey}` };
        const [creditsRes, keyRes] = await Promise.all([
            fetch('https://openrouter.ai/api/v1/credits', {
                headers,
                cache: 'no-store',
                signal: AbortSignal.timeout(6000)
            }),
            fetch('https://openrouter.ai/api/v1/auth/key', {
                headers,
                cache: 'no-store',
                signal: AbortSignal.timeout(6000)
            })
        ]);

        const creditsJson = creditsRes.ok ? await creditsRes.json() : null;
        const keyJson = keyRes.ok ? await keyRes.json() : null;

        const cData = creditsJson?.data || {};
        const kData = keyJson?.data || {};

        const totalCredits = Number(cData.total_credits ?? 0);
        const totalUsage = Number(cData.total_usage ?? kData.usage ?? 0);
        const remaining = Math.max(0, totalCredits > 0 ? totalCredits - totalUsage : Number(kData.limit_remaining ?? 0));
        const usageDaily = Number(kData.usage_daily ?? 0);
        const usageWeekly = Number(kData.usage_weekly ?? 0);
        const usageMonthly = Number(kData.usage_monthly ?? 0);

        const alertMessages: string[] = [];
        let alertLevel: 'OK' | 'WARNING' | 'CRITICAL' = 'OK';

        if (remaining <= criticalBalanceThreshold) {
            alertLevel = 'CRITICAL';
            alertMessages.push(
                `Saldo crítico en OpenRouter: quedan $${remaining.toFixed(2)} USD (umbral crítico $${criticalBalanceThreshold.toFixed(2)}).`
            );
        } else if (remaining <= lowBalanceThreshold) {
            alertLevel = 'WARNING';
            alertMessages.push(
                `Saldo bajo en OpenRouter: quedan $${remaining.toFixed(2)} USD (umbral aviso $${lowBalanceThreshold.toFixed(2)}).`
            );
        }

        if (usageDaily >= dailySpendThreshold) {
            if (alertLevel === 'OK') alertLevel = 'WARNING';
            alertMessages.push(
                `Consumo diario elevado en OpenRouter: $${usageDaily.toFixed(3)} USD hoy (límite aviso $${dailySpendThreshold.toFixed(2)}).`
            );
        }

        const avgDailyBurn = Math.max(usageDaily, usageWeekly / 7, 0.12);
        const estimatedDaysRemaining = Number((remaining / avgDailyBurn).toFixed(1));

        const status: OpenRouterCreditStatus = {
            available: Boolean(creditsRes.ok || keyRes.ok),
            total_credits_usd: round4(totalCredits),
            total_usage_usd: round4(totalUsage),
            remaining_usd: round4(remaining),
            usage_daily_usd: round4(usageDaily),
            usage_weekly_usd: round4(usageWeekly),
            usage_monthly_usd: round4(usageMonthly),
            low_balance_threshold_usd: lowBalanceThreshold,
            critical_balance_threshold_usd: criticalBalanceThreshold,
            daily_spend_threshold_usd: dailySpendThreshold,
            alert_level: alertLevel,
            alert_messages: alertMessages,
            estimated_days_remaining: estimatedDaysRemaining,
            checked_at: new Date().toISOString()
        };

        cachedStatus = { ts: Date.now(), data: status };
        return status;
    } catch (err: any) {
        console.warn('[OpenRouterCredits] Error consultando saldo OpenRouter:', err?.message || err);
        if (cachedStatus) return cachedStatus.data;
        return {
            available: false,
            total_credits_usd: 0,
            total_usage_usd: 0,
            remaining_usd: 0,
            usage_daily_usd: 0,
            usage_weekly_usd: 0,
            usage_monthly_usd: 0,
            low_balance_threshold_usd: lowBalanceThreshold,
            critical_balance_threshold_usd: criticalBalanceThreshold,
            daily_spend_threshold_usd: dailySpendThreshold,
            alert_level: 'OK',
            alert_messages: [],
            estimated_days_remaining: null,
            checked_at: new Date().toISOString()
        };
    }
}

export async function checkAndAlertOpenRouterSpend(forceRefresh = true): Promise<OpenRouterCreditStatus> {
    const status = await getOpenRouterCreditStatus(forceRefresh);
    if (!status.available || status.alert_level === 'OK') return status;

    try {
        const cooldownPath = getCooldownPath();
        let cooldowns: Record<string, number> = {};
        try {
            if (fs.existsSync(cooldownPath)) {
                cooldowns = JSON.parse(fs.readFileSync(cooldownPath, 'utf8'));
            }
        } catch {}

        const now = Date.now();
        const COOLDOWN_MS = 12 * 3600 * 1000;
        const triggers: Array<{ key: string; text: string }> = [];

        if (status.remaining_usd <= status.critical_balance_threshold_usd) {
            triggers.push({
                key: 'or_critical_balance',
                text: `🚨 *Saldo CRÍTICO en OpenRouter*: quedan *$${status.remaining_usd.toFixed(2)} USD* (~${status.estimated_days_remaining ?? '?'} días). Recargar para evitar caída al respaldo.`
            });
        } else if (status.remaining_usd <= status.low_balance_threshold_usd) {
            triggers.push({
                key: 'or_low_balance',
                text: `⚠️ *Saldo bajo en OpenRouter*: quedan *$${status.remaining_usd.toFixed(2)} USD* (~${status.estimated_days_remaining ?? '?'} días).`
            });
        }

        if (status.usage_daily_usd >= status.daily_spend_threshold_usd) {
            triggers.push({
                key: 'or_daily_spike',
                text: `💸 *Pico de gasto diario OpenRouter*: *$${status.usage_daily_usd.toFixed(3)} USD* hoy (umbral $${status.daily_spend_threshold_usd.toFixed(2)}).`
            });
        }

        const activeTriggers = triggers.filter(t => !cooldowns[t.key] || now - cooldowns[t.key] >= COOLDOWN_MS);
        if (activeTriggers.length === 0) return status;

        for (const t of activeTriggers) {
            cooldowns[t.key] = now;
        }
        try {
            fs.mkdirSync(path.dirname(cooldownPath), { recursive: true });
            fs.writeFileSync(cooldownPath, JSON.stringify(cooldowns, null, 2), 'utf8');
        } catch {}

        const message = [
            '💳 *Alerta de Consumo OpenRouter — Visión IA*',
            ...activeTriggers.map(t => `• ${t.text}`),
            ``,
            `📊 Saldo disponible: *$${status.remaining_usd.toFixed(2)} USD* | Hoy: *$${status.usage_daily_usd.toFixed(3)}* | Mes: *$${status.usage_monthly_usd.toFixed(2)}*`
        ].join('\n');

        await fetch('http://127.0.0.1:5007/send-message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: '5491156548820@c.us', message }),
            signal: AbortSignal.timeout(3000)
        });
        console.log('[OpenRouterCredits] 📲 Alerta de consumo enviada por WhatsApp:', activeTriggers.map(t => t.key).join(', '));
    } catch (err: any) {
        console.warn('[OpenRouterCredits] Aviso WhatsApp omitido:', err?.message || err);
    }

    return status;
}
