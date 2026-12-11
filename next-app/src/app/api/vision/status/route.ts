import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

function getLatestDiskCapture(): { url: string; name: string; captured_at: string; mtimeMs: number } | null {
    try {
        const capturesDir = fs.existsSync('/var/www/captures/crop_vision')
            ? '/var/www/captures/crop_vision'
            : path.join(process.cwd(), 'public', 'captures');
        if (!fs.existsSync(capturesDir)) return null;

        const files = fs.readdirSync(capturesDir)
            .filter(f => /\.(jpg|jpeg|png)$/i.test(f) && !f.includes('foto_prueba'))
            .map(f => {
                const stat = fs.statSync(path.join(capturesDir, f));
                return {
                    name: f,
                    url: `/captures/${f}`,
                    mtimeMs: stat.mtimeMs
                };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);

        if (files.length === 0) return null;
        const latestFile = files.find(f => f.name.startsWith('cenital_')) || files[0];
        return {
            url: latestFile.url,
            name: latestFile.name,
            captured_at: new Date(latestFile.mtimeMs).toISOString(),
            mtimeMs: latestFile.mtimeMs
        };
    } catch {
        return null;
    }
}
import {
    loadPlantGrid,
    reconcilePerPlantAnalysis,
    fetchLiveSoilAndHistoryContext,
    computeSpatialMicroclimateInsight
} from '@/lib/vision/PlantGridStore';
import { getShellyCameraLinkStatus } from '@/lib/vision/ShellyLightCheck';
import { getOpenRouterCreditStatus } from '@/lib/vision/OpenRouterCredits';
import {
    loadFertilizationPlans,
    resolveBatchActivePlanWeek,
    evaluateVisionPlanCorrelation
} from '@/lib/agronomy/fertilizationPlanEngine';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const adminSupabase = (supabaseUrl && supabaseServiceKey) ? createClient(supabaseUrl, supabaseServiceKey) : null;

export async function GET() {
    try {
        if (!adminSupabase) {
            return NextResponse.json({ error: 'Supabase no inicializado' }, { status: 500 });
        }

        const plantGrid = loadPlantGrid();

        // Consultar análisis más reciente + suelo en vivo + historial para tasa de crecimiento 24h/72h
        const [{ data: analyses }, liveCtx] = await Promise.all([
            adminSupabase
                .from('core_image_analyses')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(1),
            fetchLiveSoilAndHistoryContext(adminSupabase, 24)
        ]);

        const latestRaw = analyses && analyses.length > 0 ? analyses[0] : null;
        let latestAnalysis = null;

        if (latestRaw) {
            const snap = latestRaw.context_snapshot || {};
            const isCrop = snap.crop_detected ?? (
                (latestRaw.health_score ?? 0) > 0 &&
                (snap.canopy_coverage_pct ?? 0) > 0
            );

            latestAnalysis = {
                ...latestRaw,
                crop_detected: isCrop,
                phenological_stage_detected: isCrop ? (snap.phenological_stage_detected || 'FLOWERING_MID') : 'NONE',
                health_score: isCrop ? (latestRaw.health_score ?? 0) : 0,
                canopy_coverage_pct: isCrop ? (snap.canopy_coverage_pct ?? 0) : 0,
                daily_growth_delta_pct: isCrop ? (snap.daily_growth_delta_pct ?? 0) : 0,
                posture_state: isCrop ? (snap.leaf_posture || 'TURGID') : 'NONE',
                circadian_turgor_state: isCrop ? (snap.circadian_turgor_state || 'NORMAL_ASSIMILATION') : 'NONE',
                light_stress_detected: isCrop ? (snap.light_stress !== 'OPTIMAL' && snap.light_stress !== 'NONE' && snap.light_stress !== undefined) : false,
                photoperiod_audit: snap.photoperiod_audit || 'LIGHTS_ON_OK',
                bud_sites_count: isCrop ? (snap.bud_sites_count ?? 0) : 0,
                estimated_yield_grams: isCrop ? (snap.estimated_yield_grams ?? 0) : 0,
                harvest_readiness_pct: isCrop ? (snap.harvest_readiness_pct ?? 0) : 0,
                lifecycle_advisors: snap.lifecycle_advisors || null,
                tracking_summary: snap.tracking_summary || plantGrid.last_tracking_summary || null,
                per_plant_analysis: isCrop
                    ? reconcilePerPlantAnalysis(plantGrid, snap.per_plant_analysis, {
                          stage: snap.phenological_stage_detected || 'SEEDLING',
                          health_score: latestRaw.health_score ?? 78,
                          crop_detected: isCrop,
                          soilMoistureBySensorId: liveCtx.soilMoistureBySensorId,
                          historySnapshots: liveCtx.historySnapshots
                      })
                    : [],
                growth_stage_est: isCrop ? (snap.batch?.stage || 'Floración') : 'Sin cultivo',
                image_url: latestRaw.image_urls?.[0] || null,
                fertilization_plan_context: snap.fertilization_plan_context || null,
                fertilization_plan_correlation: snap.fertilization_plan_correlation || null,
                vision_model_used: snap.vision_model_used || null,
                vision_tier: snap.vision_tier || null,
                deep_audit_reason: snap.deep_audit_reason || null,
                vision_cost_usd: snap.vision_cost_usd ?? null,
                temporal_images_used: snap.temporal_images_used ?? 1
            };
        }

        // Enriquecer en vivo con el Plan de Fertilización del lote activo para mostrar siempre la correlación actualizada
        let liveFertilizationPlan: any = null;
        try {
            const targetBatchId = latestRaw?.batch_id;
            const { data: activeBatches } = targetBatchId
                ? await adminSupabase.from('core_batches').select('*').eq('id', targetBatchId).limit(1)
                : await adminSupabase.from('core_batches').select('*').order('timestamp', { ascending: false }).limit(1);

            const batchObj = activeBatches?.[0];
            if (batchObj) {
                const { data: assignRows } = await adminSupabase
                    .from('core_protocols')
                    .select('content')
                    .eq('stage', 'BATCH_FERT_ASSIGN')
                    .eq('topic', String(batchObj.id))
                    .limit(1);

                let assignedPlanId = batchObj.fertilization_plan_id ? String(batchObj.fertilization_plan_id) : '';
                let assignedOffset = Number(batchObj.fertilization_week_offset) || 0;
                let assignedSyncMode: 'biological_cycles' | 'calendar_days' = 'biological_cycles';

                if (assignRows && assignRows.length > 0 && assignRows[0].content) {
                    try {
                        const parsedAssign = JSON.parse(assignRows[0].content);
                        if (parsedAssign.planId !== undefined) assignedPlanId = String(parsedAssign.planId);
                        if (parsedAssign.weekOffset !== undefined) assignedOffset = Number(parsedAssign.weekOffset) || 0;
                        if (parsedAssign.syncMode === 'calendar_days') assignedSyncMode = 'calendar_days';
                    } catch {
                        // Ignore parse errors
                    }
                }

                if (assignedPlanId) {
                    const allPlans = await loadFertilizationPlans(adminSupabase);
                    const matchedPlan = allPlans.find((p) => p.id === assignedPlanId);

                    if (matchedPlan) {
                        const { data: recentEvents } = await adminSupabase
                            .from('core_agronomic_events')
                            .select('event_type, description, water_liters, water_volume_liters, solution_ph, solution_ec, solution_ppm, date_occurred')
                            .eq('batch_id', batchObj.id)
                            .order('date_occurred', { ascending: false })
                            .limit(5);

                        const resolvedPlan = resolveBatchActivePlanWeek(
                            batchObj,
                            matchedPlan,
                            recentEvents || [],
                            {
                                weekOffset: assignedOffset,
                                syncMode: assignedSyncMode
                            }
                        );

                        const latestMeasuredIrrig = (recentEvents || []).find(
                            (e: any) => e.solution_ph != null || e.solution_ec != null || e.solution_ppm != null
                        );

                        const correlation = evaluateVisionPlanCorrelation(
                            resolvedPlan,
                            latestAnalysis
                                ? {
                                      health_score: latestAnalysis.health_score,
                                      leaf_posture: latestAnalysis.posture_state,
                                      issues_detected: latestAnalysis.issues_detected || [],
                                      deficiencies: latestRaw?.context_snapshot?.deficiencies || [],
                                      recommendations: latestAnalysis.recommendations || '',
                                      created_at: latestAnalysis.created_at
                                  }
                                : null
                        );

                        liveFertilizationPlan = {
                            batch_id: batchObj.id,
                            strain: batchObj.strain,
                            stage: batchObj.stage,
                            plan_name: resolvedPlan.plan.name,
                            light_hours: resolvedPlan.lightHours,
                            dark_hours: resolvedPlan.darkHours,
                            cycle_total_hours: resolvedPlan.cycleTotalHours,
                            is_extended_photoperiod: resolvedPlan.isExtendedPhotoperiod,
                            stretch_factor: Number(resolvedPlan.photoperiodStretchFactor.toFixed(2)),
                            calendar_days_in_stage: resolvedPlan.calendarDaysInStage,
                            biological_cycles_completed: resolvedPlan.biologicalCyclesCompleted,
                            calendar_week_in_stage: resolvedPlan.calendarWeekInStage,
                            biological_week_in_stage: resolvedPlan.biologicalWeekInStage,
                            active_week_number: resolvedPlan.effectiveWeekNumber,
                            active_week: resolvedPlan.activeWeek,
                            latest_measured_irrigation: latestMeasuredIrrig || null,
                            correlation
                        };
                    }
                }
            }
        } catch (fertErr) {
            console.warn('[vision/status] Error resolviendo plan de fertilización en vivo:', fertErr);
        }

        // Obtener histórico de las últimas 18 capturas para curvas circadianas, crecimiento y diagnósticos
        const { data: history } = await adminSupabase
            .from('core_image_analyses')
            .select('id, created_at, health_score, context_snapshot, image_urls, recommendations')
            .order('created_at', { ascending: false })
            .limit(18);

        const timeline = (history || []).reverse().map(h => {
            const snapH = h.context_snapshot || {};
            const isCropH = snapH.crop_detected ?? (
                (h.health_score || 0) > 0 &&
                (snapH.canopy_coverage_pct || 0) > 0
            );
            return {
                id: h.id,
                timestamp: h.created_at,
                crop_detected: isCropH,
                phenological_stage: isCropH ? (snapH.phenological_stage_detected || 'FLOWERING_MID') : 'NONE',
                health_score: isCropH ? (h.health_score || 0) : 0,
                canopy_coverage: isCropH ? (snapH.canopy_coverage_pct || 0) : 0,
                daily_growth_delta: isCropH ? (snapH.daily_growth_delta_pct || 0) : 0,
                bud_sites_count: isCropH ? (snapH.bud_sites_count || 0) : 0,
                estimated_yield_grams: isCropH ? (snapH.estimated_yield_grams || 0) : 0,
                harvest_readiness_pct: isCropH ? (snapH.harvest_readiness_pct || 0) : 0,
                leaf_posture: isCropH ? (snapH.leaf_posture || 'TURGID') : 'NONE',
                circadian_state: isCropH ? (snapH.circadian_turgor_state || 'NORMAL_ASSIMILATION') : 'NONE',
                per_plant_analysis: isCropH && Array.isArray(snapH.per_plant_analysis) ? snapH.per_plant_analysis : [],
                recommendations: h.recommendations || '',
                image_url: h.image_urls?.[0] || null
            };
        });

        const [shellyLink, openrouterBilling] = await Promise.all([
            getShellyCameraLinkStatus(
                plantGrid,
                adminSupabase,
                latestRaw?.created_at || null
            ),
            getOpenRouterCreditStatus().catch(() => null)
        ]);

        const latestDisk = getLatestDiskCapture();
        const diskMatchesAnalysis = Boolean(
            latestDisk && latestAnalysis?.image_url && latestDisk.url === latestAnalysis.image_url
        );
        const analysisInProgress = Boolean(
            latestDisk && !diskMatchesAnalysis && (Date.now() - latestDisk.mtimeMs) < 90000
        );
        const latestImageUrl = latestDisk?.url || latestAnalysis?.image_url || null;

        const spatialMicroclimate = latestAnalysis?.crop_detected
            ? computeSpatialMicroclimateInsight(plantGrid, latestAnalysis.per_plant_analysis || [])
            : null;

        return NextResponse.json({
            camera: {
                model: 'Sony IMX708 (Camera Module 3 Wide 120°)',
                orientation: 'Cenital (Top-Down)',
                resolution: '12 MP con Autofoco y HDR activo',
                interval: `Vinculada a ${shellyLink.linked_shelly_name} (${shellyLink.is_on ? 'ENCENDIDO' : 'APAGADO'})`
            },
            plant_grid: plantGrid,
            spatial_microclimate: spatialMicroclimate,
            shelly_link: shellyLink,
            openrouter_billing: openrouterBilling,
            latest_image_url: latestImageUrl,
            latest_disk_capture: latestDisk
                ? {
                      url: latestDisk.url,
                      name: latestDisk.name,
                      captured_at: latestDisk.captured_at
                  }
                : null,
            analysis_in_progress: analysisInProgress,
            latest_analysis: latestAnalysis,
            fertilization_plan_live: liveFertilizationPlan,
            timeline
        });
    } catch (err: any) {
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}
