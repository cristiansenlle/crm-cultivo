import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import {
    loadPlantGrid,
    savePlantGrid,
    normalizeBox2dToPct,
    reconcileSpatialTracking,
    reconcilePerPlantAnalysis,
    PerPlantAnalysis,
    DetectedPlantBox,
    PlantGridLayout,
    SpatialMicroclimateInsight,
    computeSpatialMicroclimateInsight
} from './PlantGridStore';
import {
    RED_HOT_COOKIES_FEEDING_PLAN,
    resolveBatchActivePlanWeek,
    evaluateVisionPlanCorrelation,
    VisionPlanCorrelation
} from '../agronomy/fertilizationPlanEngine';
import { checkAndAlertOpenRouterSpend } from './OpenRouterCredits';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const adminSupabase = (supabaseUrl && supabaseServiceKey) ? createClient(supabaseUrl, supabaseServiceKey) : null;

export interface LifecycleAdvisors {
    topping_lst_advice: string;
    scrog_tucking_advice: string;
    optimal_flip_advice: string;
    defoliation_advice: string;
    staggered_harvest_advice: string;
}

export interface VisionAnalysisResult {
    crop_detected: boolean;
    phenological_stage_detected:
        | 'SEEDLING'
        | 'VEGETATIVE_EARLY'
        | 'VEGETATIVE_SCROG'
        | 'PRE_FLOWER_STRETCH'
        | 'FLOWERING_MID'
        | 'RIPENING_SENESCENCE'
        | 'HARVEST_READY'
        | 'NONE';
    health_score: number | null;
    canopy_coverage_pct: number;
    daily_growth_delta_pct: number;
    leaf_posture: 'PRAYING' | 'TURGID' | 'DROOPING' | 'CLAWING' | 'NONE' | 'UNKNOWN';
    circadian_turgor_state:
        | 'PEAK_PRAYING'
        | 'NORMAL_ASSIMILATION'
        | 'CIRCADIAN_ANTICIPATION_REST'
        | 'STRESS_DROOP'
        | 'NONE';
    light_stress: 'OPTIMAL' | 'LIGHT_BLEACHING' | 'HEAT_TACOING' | 'NONE' | 'UNKNOWN';
    photoperiod_audit: 'LIGHTS_ON_OK' | 'LIGHTS_OFF_OK' | 'LIGHT_LEAK_ALERT';
    bud_sites_count: number;
    estimated_yield_grams: number;
    harvest_readiness_pct: number;
    lifecycle_advisors: LifecycleAdvisors;
    per_plant_analysis: PerPlantAnalysis[];
    unmapped_plants_detected?: DetectedPlantBox[];
    tracking_summary?: PlantGridLayout['last_tracking_summary'] | null;
    spatial_microclimate?: SpatialMicroclimateInsight | null;
    deficiencies: string[];
    pests_detected: string[];
    issues_detected: string[];
    diagnosis: string;
    recommendations: string;
    suggested_actions?: Array<{
        type: string;
        event_type: string;
        description: string;
        water_liters?: number;
        ph_water?: number;
        ec_target?: number;
    }>;
    fertilization_plan_correlation?: VisionPlanCorrelation;
    vision_model_used?: string;
    vision_tier?: 'HOURLY_FAST' | 'DEEP_REASONING';
    deep_audit_reason?: 'MANUAL' | 'DAILY_SUMMARY' | 'CRITICAL_ANOMALY' | null;
    vision_cost_usd?: number | null;
    temporal_images_used?: number;
}

export class VisionAgentEngine {
    /**
     * Analiza una imagen cenital del cultivo cruzando el Mapa Espacial de Cuadrícula (Plant Grid),
     * múltiples genéticas, telemetría ambiental, humedad de suelo y biopotencial vegetal.
     */
    static async analyzeCenitalCapture(
        imageBase64Data: string,
        imageUrl: string,
        batchId?: string,
        options?: {
            skipAutoTrack?: boolean;
            preDetectedBoxes?: DetectedPlantBox[];
            forceDeepAudit?: boolean;
            deepAuditReason?: 'MANUAL' | 'DAILY_SUMMARY' | 'CRITICAL_ANOMALY';
        }
    ): Promise<VisionAnalysisResult> {
        if (!adminSupabase) {
            throw new Error('Cliente Supabase no configurado en el servidor');
        }

        // 1. Obtener lote activo si no se especificó
        let activeBatch: any = null;
        if (batchId) {
            const { data } = await adminSupabase.from('core_batches').select('*').eq('id', batchId).single();
            activeBatch = data;
        } else {
            const { data } = await adminSupabase.from('core_batches').select('*').order('timestamp', { ascending: false }).limit(1);
            if (data && data.length > 0) activeBatch = data[0];
        }

        let resolvedBatchId = activeBatch?.id;
        if (!resolvedBatchId) {
            const { data: anyBatch } = await adminSupabase.from('core_batches').select('id').limit(1);
            resolvedBatchId = anyBatch?.[0]?.id || 'NIcole Punch 2-2026';
        }
        const roomId = activeBatch?.room_id || activeBatch?.location || null;

        let formattedImageData = imageBase64Data;
        if (!formattedImageData.startsWith('data:image/')) {
            formattedImageData = `data:image/jpeg;base64,${imageBase64Data}`;
        }

        // 2. Cargar Mapa Espacial y ejecutar Auto-Tracking visual previo si está habilitado
        let plantGrid = loadPlantGrid();
        let preTrackingSummary: PlantGridLayout['last_tracking_summary'] | null = plantGrid.last_tracking_summary || null;
        let detectedBoxes: DetectedPlantBox[] = Array.isArray(options?.preDetectedBoxes) ? options!.preDetectedBoxes : [];

        if (plantGrid.auto_track_enabled !== false && !options?.skipAutoTrack) {
            try {
                const blindDet = await this.detectContainersBlind(formattedImageData);
                const currActiveCount = plantGrid.zones.filter(z => z.active).length;
                if (
                    blindDet?.crop_detected &&
                    Array.isArray(blindDet.detected_plants) &&
                    blindDet.detected_plants.length >= Math.max(1, Math.floor(currActiveCount * 0.4))
                ) {
                    detectedBoxes = blindDet.detected_plants;
                    const trackRes = reconcileSpatialTracking(plantGrid, blindDet.detected_plants, {
                        forceSnap: false,
                        allowAddNew: plantGrid.auto_add_remove_zones !== false,
                        markMissing: false,
                        replaceAll: false,
                        maxMatchDistancePct: 28
                    });
                    preTrackingSummary = trackRes.updatedGrid.last_tracking_summary || preTrackingSummary;
                    if (trackRes.movedCount > 0 || trackRes.addedZones.length > 0 || trackRes.missingZones.length > 0) {
                        plantGrid = savePlantGrid(trackRes.updatedGrid);
                        console.log('[VisionAgentEngine] 🎯 Auto-Tracking previo actualizado:', trackRes.summaryMessage);
                    }
                }
            } catch (trackErr: any) {
                console.warn('[VisionAgentEngine] Auto-Tracking previo omitido:', trackErr?.message || trackErr);
            }
        }

        const activeZones = plantGrid.zones.filter(z => z.active);

        // 3. Consultar capturas previas válidas para Delta Diario y tasa individual 24h/72h
        let prevCanopyCoverage: number | null = null;
        let historySnapshots: Array<{ created_at: string; per_plant_analysis?: any[] }> = [];
        try {
            const { data: prevAnalyses } = await adminSupabase
                .from('core_image_analyses')
                .select('created_at, context_snapshot, health_score')
                .order('created_at', { ascending: false })
                .limit(20);

            if (prevAnalyses && prevAnalyses.length > 0) {
                historySnapshots = prevAnalyses
                    .filter((a: any) => a.context_snapshot?.crop_detected === true && Array.isArray(a.context_snapshot?.per_plant_analysis))
                    .map((a: any) => ({
                        created_at: a.created_at,
                        per_plant_analysis: a.context_snapshot.per_plant_analysis
                    }));

                const validPrev = prevAnalyses.find(
                    a => a.context_snapshot?.crop_detected === true && (a.context_snapshot?.canopy_coverage_pct ?? 0) > 0
                );
                if (validPrev) {
                    prevCanopyCoverage = Number(validPrev.context_snapshot.canopy_coverage_pct);
                }
            }
        } catch (e) {
            console.warn('[VisionAgentEngine] No se pudo consultar análisis previo para delta de crecimiento:', e);
        }

        // 4. Recopilar contexto agronómico, climático y bioeléctrico
        let roomData: any = null;
        let recentClimate: any = null;
        let recentPhyto: any = null;
        let recentEvents: any = null;
        let recentSoil: any = null;

        if (roomId) {
            const { data: room } = await adminSupabase.from('core_rooms').select('id, name, phase').eq('id', roomId).single();
            roomData = room;

            const { data: climate } = await adminSupabase.from('daily_telemetry')
                .select('created_at, temperature_c, humidity_percent, vpd_ambient_kpa, vpd_leaf_kpa')
                .eq('room_id', roomId)
                .order('created_at', { ascending: false })
                .limit(3);
            recentClimate = climate;
        }

        try {
            const { data: phyto } = await adminSupabase.from('device_logs')
                .select('created_at, payload, event')
                .eq('source', 'plant_electrophysiology')
                .order('created_at', { ascending: false })
                .limit(1);
            if (phyto && phyto.length > 0) recentPhyto = phyto[0].payload || phyto[0].event;
        } catch (e) {
            console.warn('No se pudo obtener registro bioeléctrico:', e);
        }

        try {
            const [{ data: soilSensors }, { data: soilTele }] = await Promise.all([
                adminSupabase.from('core_soil_sensors').select('id, board_id, pin_index, name').order('pin_index', { ascending: true }),
                adminSupabase.from('soil_telemetry').select('sensor_id, moisture_pct, created_at').order('created_at', { ascending: false }).limit(80)
            ]);
            if (soilSensors && soilSensors.length > 0) {
                recentSoil = soilSensors.map((s: any) => {
                    const latestRead = (soilTele || []).find((t: any) => t.sensor_id === s.id);
                    return {
                        sensor_id: s.id,
                        pin_index: s.pin_index,
                        name: s.name,
                        moisture_pct: latestRead?.moisture_pct ?? null,
                        last_read_at: latestRead?.created_at ?? null
                    };
                });
            }
        } catch (e) {
            console.warn('No se pudo obtener registro de suelo:', e);
        }

        try {
            const { data: events } = await adminSupabase.from('core_agronomic_events')
                .select('event_type, description, water_liters, water_volume_liters, solution_ph, solution_ec, solution_ppm, date_occurred')
                .eq('batch_id', resolvedBatchId)
                .order('date_occurred', { ascending: false })
                .limit(4);
            recentEvents = events;
        } catch (e) {
            console.warn('No se pudieron obtener eventos recientes:', e);
        }

        let daysInStage = 0;
        if (activeBatch) {
            const startDate = activeBatch.last_stage_date || activeBatch.start_date || activeBatch.created_at;
            if (startDate) {
                daysInStage = Math.max(0, Math.floor((Date.now() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24)));
            }
        }

        const resolvedFertPlan = activeBatch
            ? resolveBatchActivePlanWeek(activeBatch, RED_HOT_COOKIES_FEEDING_PLAN, recentEvents || [])
            : null;

        const fertilizationPlanContext = resolvedFertPlan ? {
            plan_name: resolvedFertPlan.plan.name,
            photoperiod_metrics: {
                light_hours: resolvedFertPlan.lightHours,
                dark_hours: resolvedFertPlan.darkHours,
                cycle_total_hours: resolvedFertPlan.cycleTotalHours,
                is_extended_photoperiod_over_24h: resolvedFertPlan.isExtendedPhotoperiod,
                stretch_factor: Number(resolvedFertPlan.photoperiodStretchFactor.toFixed(2)),
                calendar_days_in_stage: resolvedFertPlan.calendarDaysInStage,
                biological_cycles_completed: resolvedFertPlan.biologicalCyclesCompleted,
                calendar_week_in_stage: resolvedFertPlan.calendarWeekInStage,
                biological_week_in_stage: resolvedFertPlan.biologicalWeekInStage,
                active_week_number: resolvedFertPlan.effectiveWeekNumber
            },
            active_week_target: resolvedFertPlan.activeWeek ? {
                stage: resolvedFertPlan.activeWeek.stage,
                week_number: resolvedFertPlan.activeWeek.week_number,
                phenology_name: resolvedFertPlan.activeWeek.phenology,
                target_ph_range: `${resolvedFertPlan.activeWeek.target_ph_min}-${resolvedFertPlan.activeWeek.target_ph_max}`,
                target_ec_range_mS_cm: `${resolvedFertPlan.activeWeek.target_ec_min}-${resolvedFertPlan.activeWeek.target_ec_max}`,
                target_ppm_500_range: `${resolvedFertPlan.activeWeek.target_ppm_min}-${resolvedFertPlan.activeWeek.target_ppm_max}`,
                water_per_plant_liters: `${resolvedFertPlan.plan.water_per_plant_liters} L`,
                main_mineral_irrigation: resolvedFertPlan.activeWeek.primary_nutrients,
                secondary_irrigation: resolvedFertPlan.activeWeek.secondary_nutrients,
                agronomic_notes: resolvedFertPlan.activeWeek.notes
            } : null
        } : null;

        const contextDossier = {
            timestamp: new Date().toISOString(),
            batch: activeBatch ? {
                id: activeBatch.id,
                strain: activeBatch.strain,
                stage: activeBatch.stage || roomData?.phase || 'Floración',
                days_in_stage: daysInStage,
                photoperiod: {
                    light_hours: activeBatch.light_hours || 12,
                    dark_hours: activeBatch.dark_hours || 12
                },
                room: roomData?.name || activeBatch.location || 'Sala Principal'
            } : 'Sin lote activo vinculado',
            fertilization_plan_context: fertilizationPlanContext,
            spatial_plant_grid: {
                dimensions: `${plantGrid.grid_rows} filas x ${plantGrid.grid_cols} columnas`,
                scrog_net_installed: plantGrid.scrog_net_installed,
                target_flip_coverage_pct: plantGrid.target_flip_coverage_pct,
                previous_canopy_coverage_pct: prevCanopyCoverage,
                layout_mode: plantGrid.layout_mode || 'grid',
                mapped_plants: activeZones.map(z => {
                    const zcx = (z.x_pct ?? 0) + (z.w_pct ?? 10) / 2;
                    const zcy = (z.y_pct ?? 0) + (z.h_pct ?? 14.5) / 2;
                    let matchedPreScan: DetectedPlantBox | null = null;
                    let bestPreDist = 16;
                    if (detectedBoxes.length > 0) {
                        const rawCoords = detectedBoxes.flatMap(b => (Array.isArray(b.box_2d) ? b.box_2d.slice(0, 4).map(Number) : []));
                        const boxScale: 1000 | 100 = rawCoords.length > 0 && Math.max(...rawCoords) > 100.5 ? 1000 : 100;
                        for (const box of detectedBoxes) {
                            const pct = normalizeBox2dToPct(box.box_2d, boxScale);
                            if (!pct) continue;
                            const dist = Math.hypot((pct.x_pct + pct.w_pct / 2) - zcx, (pct.y_pct + pct.h_pct / 2) - zcy);
                            if (dist < bestPreDist) {
                                bestPreDist = dist;
                                matchedPreScan = box;
                            }
                        }
                    }
                    return {
                        zone_id: z.zone_id,
                        bounding_box_pct: `X: ${Math.round(z.x_pct ?? 0)}% a ${Math.round((z.x_pct ?? 0) + (z.w_pct ?? 33))}%, Y: ${Math.round(z.y_pct ?? 0)}% a ${Math.round((z.y_pct ?? 0) + (z.h_pct ?? 50))}% del encuadre`,
                        position: `Región (${Math.round(z.x_pct ?? 0)}%-${Math.round((z.x_pct ?? 0) + (z.w_pct ?? 33))}% horiz, ${Math.round(z.y_pct ?? 0)}%-${Math.round((z.y_pct ?? 0) + (z.h_pct ?? 50))}% vert)`,
                        plant_name: z.plant_name,
                        strain: z.strain,
                        biotype: z.biotype,
                        natural_anthocyanins_purple: z.natural_anthocyanins,
                        expected_flowering_days: z.expected_flowering_days,
                        soil_sensor: z.soil_sensor_pin,
                        bio_channel: z.bio_channel,
                        visual_pre_scan: matchedPreScan
                            ? {
                                  pot_description: matchedPreScan.pot_description || matchedPreScan.notes || null,
                                  estimated_canopy_share_pct: matchedPreScan.estimated_canopy_share_pct ?? null,
                                  dome_detected: matchedPreScan.dome_detected ?? null,
                                  visual_substrate_moisture: matchedPreScan.visual_substrate_moisture ?? null
                              }
                            : undefined
                    };
                })
            },
            climate_telemetry: recentClimate || 'Sin lecturas recientes',
            soil_sensor: recentSoil || 'Sin sensor centinela',
            plant_electrophysiology: recentPhyto || 'Sin lectura bioeléctrica',
            recent_events: recentEvents || []
        };

        // 5. Elaborar el Prompt Experto en Visión Cenital v2.0 (Ciclo Completo + Plantas Individuales + Multigenética)
        const prompt = `Actúa como un Agrónomo Senior y Especialista en Visión Computacional para Cultivo Indoor de Cannabis de Alto Rendimiento.
Analiza la siguiente IMAGEN CENITAL (Top-Down, cámara fija de 120° en el techo mirando hacia la carpa de cultivo).

CONTEXTO REAL EN VIVO Y MAPA ESPACIAL DE PLANTAS:
${JSON.stringify(contextDossier, null, 2)}

INSTRUCCIONES ESTRICTAS DE ANÁLISIS CENITAL v2.0 (CICLO COMPLETO E INDIVIDUALIZACIÓN):

0. DETECCIÓN DE CULTIVO (crop_detected: boolean):
   - Determina si en la imagen se observan plantas reales de cannabis o un entorno de cultivo vegetal.
   - Si la imagen muestra una habitación doméstica, muebles, televisor, techo, paredes o personas sin plantas visibles:
     DEBES asignar obligatoriamente:
     "crop_detected": false,
     "phenological_stage_detected": "NONE",
     "health_score": 0,
     "canopy_coverage_pct": 0,
     "daily_growth_delta_pct": 0,
     "leaf_posture": "NONE",
     "circadian_turgor_state": "NONE",
     "light_stress": "NONE",
     "photoperiod_audit": "LIGHTS_ON_OK",
     "bud_sites_count": 0,
     "estimated_yield_grams": 0,
     "harvest_readiness_pct": 0,
     "per_plant_analysis": []
   - Si hay cultivo visible, asigna "crop_detected": true y ejecuta el análisis completo de los puntos 1 al 8:

1. ETAPA FENOLÓGICA Y COBERTURA DE DOSEL:
   - Clasifica "phenological_stage_detected" en: "SEEDLING", "VEGETATIVE_EARLY", "VEGETATIVE_SCROG", "PRE_FLOWER_STRETCH", "FLOWERING_MID", "RIPENING_SENESCENCE", o "HARVEST_READY".
   - Calcula "canopy_coverage_pct" (0 a 100%) de área verde sobre el total de la malla/carpa.
   - Calcula "daily_growth_delta_pct": tasa de expansión diaria estimada según el vigor o comparando con previous_canopy_coverage_pct.

2. MAPEO INDIVIDUAL DE PLANTAS POR COORDENADAS ESPACIALES Y TRACKING AUTOMÁTICO (per_plant_analysis):
   - Cada planta en mapped_plants tiene su recuadro actual en "bounding_box_pct" (X: 0%-100%, Y: 0%-100%). Si movieron ligeramente la maceta respecto a ese recuadro, búscala en las cercanías y reporta su caja real en "detected_box_2d".
   - OBLIGATORIO: "per_plant_analysis" DEBE contener exactamente ${activeZones.length} elementos, uno por cada planta en mapped_plants (${activeZones.map(z => z.zone_id).join(', ')}), respetando exactamente su "zone_id", "plant_name" y "strain". No omitas ninguna zona mapeada.
   - Si la etapa es "SEEDLING", "VEGETATIVE_EARLY" o "VEGETATIVE_SCROG", asigna obligatoriamente "bud_count": 0, "maturity_pct": 0, "estimated_yield_grams": 0, "harvest_readiness_pct": 0 y "harvest_status": "VEGETATIVE".
   - Para CADA planta listada en mapped_plants (apóyate en su bounding_box_pct y visual_pre_scan):
     * OBSERVACIÓN INDIVIDUAL REAL Y PROHIBICIÓN DE PLANTILLAS REPETIDAS: Está PROHIBIDO repetir el mismo "canopy_share_pct" (como 2% en todas) o copiar descripciones genéricas idénticas en serie. Debes evaluar el tamaño foliar real visible en cada maceta (por ej., una planta vegetativa más grande en maceta de color o con varios nudos debe reflejar mayor "canopy_share_pct" y vigor que plántulas más pequeñas de 2 cotiledones), describiendo rasgos físicos reales de esa zona en "pheno_traits_observed" y "specific_diagnosis".
     * Estado de salud individual (0-100), % real de su zona ocupada por hojas verdes ("canopy_share_pct": entero realista entre 3 y 80 según la masa foliar observada), postura foliar ("PRAYING", "TURGID", "DROOPING", "CLAWING").
     * COORDENADA REAL DETECTADA ("detected_box_2d"): array [ymin, xmin, ymax, xmax] en escala entera 0..1000 delimitando toda la maceta/domo/planta real correspondiente a esta zona (o null si esa maceta fue retirada de la carpa).
     * AUDITORÍA DE DOMO / CÚPULA DE HUMEDAD: "dome_detected" (true/false si tiene botella o cúpula plástica encima) y "dome_status" ("NONE", "OPTIMAL_HUMIDITY", "HIGH_CONDENSATION", "LEAVES_TOUCHING_REMOVE_SOON").
     * HUMEDAD VISUAL DEL SUSTRATO: "visual_substrate_moisture" ("WET", "MOIST_OPTIMAL", "DRY_SURFACE", "UNKNOWN") evaluando el tono oscuro/húmedo vs marrón claro/seco de la turba/sustrato visible en la maceta (respaldo clave para macetas sin sonda o con sonda en 0%).
     * ETIQUETA VISIBLE: "visual_label_read" si se lee un número o código en la maceta/domo (ej. "A1", "P9", "1"), o null.
     * DIFERENCIACIÓN MULTIGENÉTICA y REGLA DE ANTOCIANINAS ("GENETIC_NORMAL" vs "STRESS_INDUCED").
     * Conteo de colas ("bud_count"), % madurez ("maturity_pct") y "harvest_status".
   - PLANTAS ADICIONALES NO MAPEADAS ("unmapped_plants_detected"): si ves macetas o plántulas nuevas fuera de las zonas listadas, devuélvelas con su "box_2d": [ymin, xmin, ymax, xmax] en escala 0..1000, "dome_detected", "dome_status" y "visual_substrate_moisture".

3. ASISTENTES DE CICLO COMPLETO (lifecycle_advisors):
   - "topping_lst_advice": Recomendación de poda apical o amarre LST según simetría de cada planta.
   - "scrog_tucking_advice": Indica qué cuadrantes tienen huecos vacíos en la red SCROG y hacia dónde doblar (tuck) las ramas más altas.
   - "optimal_flip_advice": Indica si ya se alcanzó el % óptimo de malla (${plantGrid.target_flip_coverage_pct}%) para pasar a 12/12 o cuántos días faltan según el biotipo.
   - "defoliation_advice": Mapa de deshoje selectivo indicando en qué cuadrantes hay hojas abanico grandes tapando flores inferiores o bloqueando el flujo de aire.
   - "staggered_harvest_advice": Plan de cosecha escalonada comparando las genéticas presentes (cuál cortar primero y a cuál darle más días).

4. CONTEO DE COLAS Y PREDICCIÓN DE COSECHA:
   - "bud_sites_count": Suma total de colas/ápices florales principales visibles en toda la carpa.
   - "estimated_yield_grams": Estimación realista en gramos secos para el lote según densidad de colas y cobertura.
   - "harvest_readiness_pct": Promedio global de maduración (0-100%).

5. AUDITORÍA DE FOTOPERÍODO Y RITMO CIRCADIANO (SOPORTE PARA CICLOS >24 HS):
   - "photoperiod_audit": "LIGHTS_ON_OK" si hay luz normal, "LIGHTS_OFF_OK" si está oscuro en horario nocturno, "LIGHT_LEAK_ALERT" si se detecta contaminación lumínica.
   - "circadian_turgor_state": "PEAK_PRAYING" (hojas a 45°), "NORMAL_ASSIMILATION", "CIRCADIAN_ANTICIPATION_REST" (descanso normal pre-apagado), o "STRESS_DROOP".
   - ATENCIÓN A FOTOPERÍODOS EXTENDIDOS (>24 HS): Revisa "fertilization_plan_context.photoperiod_metrics". Si "is_extended_photoperiod_over_24h" es true (ej. 18L/12O = 30h o 24L/12O = 36h), el ciclo circadiano dura más de 24h y las fases fenológicas pueden estirarse. Evalúa el progreso de floración por los "biological_cycles_completed" y el hinchazón real de cálices, evitando recomendar el corte prematuro de Nitrógeno (Flora Sem 6) si la planta aún está en engorde floral activo debido al estiramiento del fotoperíodo.

6. CORRELACIÓN CON EL PLAN DE FERTILIZACIÓN SEMANAL ("fertilization_plan_context"):
   - Cruza la reacción visual de la planta (postura foliar PRAYING/CLAWING/DROOPING, puntas quemadas, clorosis o antocianinas) con la semana activa del Plan de Fertilización ("active_week_target": EC objetivo, pH objetivo, PPM 500, dosis de Hybrids/Short Flowering, PK Booster, Calcium y riego secundario con BioEnhancer/Big One) y los últimos riegos en "recent_events".
   - En "diagnosis" y "recommendations", incluye explícitamente cómo está reaccionando el lote al Plan de Fertilización de la semana actual y si conviene mantener el 100% de la dosis mineral, reducirla (-20% a -25% por garras/puntas quemadas) o reforzar Ca/Mg/PK.

RESPONDE EXCLUSIVAMENTE CON UN OBJETO JSON VÁLIDO CON ESTA ESTRUCTURA EXACTA:
{
  "crop_detected": true,
  "phenological_stage_detected": "FLOWERING_MID",
  "health_score": 90,
  "canopy_coverage_pct": 78,
  "daily_growth_delta_pct": 2.4,
  "leaf_posture": "PRAYING",
  "circadian_turgor_state": "PEAK_PRAYING",
  "light_stress": "OPTIMAL",
  "photoperiod_audit": "LIGHTS_ON_OK",
  "bud_sites_count": 42,
  "estimated_yield_grams": 380,
  "harvest_readiness_pct": 65,
  "lifecycle_advisors": {
    "topping_lst_advice": "Estructura apical consolidada.",
    "scrog_tucking_advice": "Guiar ramas centrales de A2 hacia el borde superior izquierdo de A1.",
    "optimal_flip_advice": "Lote ya en floración con cobertura óptima.",
    "defoliation_advice": "Deshojar 4-5 hojas abanico internas entre B1 y B2 para liberar flujo de aire.",
    "staggered_harvest_advice": "Nicole Punch (A1-A3) presenta maduración 7 días más avanzada que Gorilla Glue (B3)."
  },
  "per_plant_analysis": [
    {
      "zone_id": "A1",
      "plant_name": "RHC 2/2026",
      "strain": "Red Hot Cookies",
      "health_score": 84,
      "canopy_share_pct": 12,
      "leaf_posture": "TURGID",
      "pheno_traits_observed": "Cotiledones expandidos y primer par de hojas verdaderas vigoroso",
      "bud_count": 0,
      "maturity_pct": 0,
      "harvest_status": "VEGETATIVE",
      "anthocyanin_expression": "NONE",
      "detected_box_2d": [45, 30, 310, 260],
      "dome_detected": true,
      "dome_status": "OPTIMAL_HUMIDITY",
      "visual_substrate_moisture": "MOIST_OPTIMAL",
      "visual_label_read": null,
      "specific_diagnosis": "Plántula estable con cúpula limpia y sustrato con humedad uniforme.",
      "specific_action": "Mantener cúpula y ventilar 15 minutos diarios."
    }
  ],
  "unmapped_plants_detected": [],
  "deficiencies": [],
  "pests_detected": [],
  "issues_detected": [],
  "diagnosis": "Diagnóstico agronómico integral.",
  "recommendations": "Recomendaciones operativas.",
  "suggested_actions": []
}`;

        const buildDeepAddendum = (refImages: Array<{ label: string; dataUrl: string }>, reason: string) => `

MODO AUDITORÍA AGRONÓMICA PROFUNDA (NIVEL 2 — MOTIVO: ${reason}):
Se adjuntan ${refImages.length > 0 ? `${refImages.length} capturas históricas previas (${refImages.map(r => r.label).join(', ')}) junto con [IMAGEN ACTUAL / PRESENTE]` : 'la imagen actual en máxima prioridad analítica'}.
Razona paso a paso internamente antes de emitir el JSON:
1. COMPARACIÓN TEMPORAL REAL: Si hay imágenes previas (24h/72h), contrasta expansión foliar, vigor de brotes laterales, progreso hacia la meta SCROG (${plantGrid.target_flip_coverage_pct}%) y si manchas o posturas empeoraron o mejoraron.
2. VEGETATIVO AVANZADO / PREFLORA: Recomienda exactamente en qué zonas hacer topping, amarre LST o doblado bajo malla (tucking) y estima en cuántos días conviene pasar a 12/12.
3. FLORACIÓN Y RIESGO SANITARIO: Diferencia puntas quemadas por exceso de EC vs. estrés térmico/lumínico superior, evalúa carencias tempranas (Ca/Mg, P/K) y detecta zonas densas con riesgo de botrytis/oídio o ventana de lavado/cosecha.`;

        const deepState = this.loadDeepAuditState();
        const nowMs = Date.now();
        const isHourlyDailyDue = nowMs - (deepState.last_daily_deep_ms || 0) >= 22 * 3600 * 1000;
        const isReactiveCooldownReady = nowMs - (deepState.last_reactive_deep_ms || 0) >= 6 * 3600 * 1000;

        let parsedResult: VisionAnalysisResult;
        let visionModelUsed = 'google/gemini-3.5-flash-lite';
        let visionTier: 'HOURLY_FAST' | 'DEEP_REASONING' = 'HOURLY_FAST';
        let deepAuditReason: 'MANUAL' | 'DAILY_SUMMARY' | 'CRITICAL_ANOMALY' | null = null;
        let totalCostUsd = 0;
        let hasCost = false;
        let temporalImagesUsed = 1;

        if (options?.forceDeepAudit) {
            const refImgs = this.findHistoricalReferenceImages(path.basename(imageUrl || ''));
            deepAuditReason = options.deepAuditReason || 'MANUAL';
            const deepRes = await this.callVisionModelWithMeta<VisionAnalysisResult>(
                prompt + buildDeepAddendum(refImgs, deepAuditReason),
                formattedImageData,
                'diagnosis_deep',
                refImgs
            );
            parsedResult = deepRes.data;
            visionModelUsed = deepRes.modelUsed;
            visionTier = 'DEEP_REASONING';
            temporalImagesUsed = 1 + refImgs.length;
            if (typeof deepRes.costUsd === 'number') {
                totalCostUsd += deepRes.costUsd;
                hasCost = true;
            }
            this.saveDeepAuditState({
                ...deepState,
                ...(deepAuditReason === 'DAILY_SUMMARY' ? { last_daily_deep_ms: nowMs } : {})
            });
        } else {
            const hourlyRes = await this.callVisionModelWithMeta<VisionAnalysisResult>(
                prompt,
                formattedImageData,
                'diagnosis_hourly'
            );
            parsedResult = hourlyRes.data;
            visionModelUsed = hourlyRes.modelUsed;
            if (typeof hourlyRes.costUsd === 'number') {
                totalCostUsd += hourlyRes.costUsd;
                hasCost = true;
            }

            const hourlyIsCrop = parsedResult.crop_detected ?? (
                parsedResult.health_score !== null &&
                (parsedResult.health_score ?? 0) > 0 &&
                (parsedResult.canopy_coverage_pct ?? 0) > 0
            );
            const hasCriticalAnomaly = Boolean(
                hourlyIsCrop && (
                    (parsedResult.health_score !== null && parsedResult.health_score < 72) ||
                    parsedResult.leaf_posture === 'DROOPING' ||
                    parsedResult.leaf_posture === 'CLAWING' ||
                    (parsedResult.light_stress && parsedResult.light_stress !== 'OPTIMAL' && parsedResult.light_stress !== 'NONE') ||
                    (Array.isArray(parsedResult.pests_detected) && parsedResult.pests_detected.length > 0)
                )
            );

            let escalateReason: 'CRITICAL_ANOMALY' | 'DAILY_SUMMARY' | null = null;
            if (hasCriticalAnomaly && isReactiveCooldownReady) {
                escalateReason = 'CRITICAL_ANOMALY';
            } else if (hourlyIsCrop && isHourlyDailyDue) {
                escalateReason = 'DAILY_SUMMARY';
            }

            if (escalateReason) {
                try {
                    const refImgs = this.findHistoricalReferenceImages(path.basename(imageUrl || ''));
                    const deepRes = await this.callVisionModelWithMeta<VisionAnalysisResult>(
                        prompt + buildDeepAddendum(refImgs, escalateReason),
                        formattedImageData,
                        'diagnosis_deep',
                        refImgs
                    );
                    parsedResult = deepRes.data;
                    visionModelUsed = deepRes.modelUsed;
                    visionTier = 'DEEP_REASONING';
                    deepAuditReason = escalateReason;
                    temporalImagesUsed = 1 + refImgs.length;
                    if (typeof deepRes.costUsd === 'number') {
                        totalCostUsd += deepRes.costUsd;
                        hasCost = true;
                    }
                    this.saveDeepAuditState({
                        last_daily_deep_ms: escalateReason === 'DAILY_SUMMARY' ? nowMs : (deepState.last_daily_deep_ms || 0),
                        last_reactive_deep_ms: escalateReason === 'CRITICAL_ANOMALY' ? nowMs : (deepState.last_reactive_deep_ms || 0)
                    });
                    console.log(`[VisionAgentEngine] 🧠 Escalado automático a Nivel 2 (${escalateReason}) con ${visionModelUsed} (${temporalImagesUsed} imgs)`);
                } catch (deepErr: any) {
                    console.warn('[VisionAgentEngine] Escalado Nivel 2 omitido, conservando análisis horario:', deepErr?.message || deepErr);
                }
            }
        }

        const visionCostUsd = hasCost ? Number(totalCostUsd.toFixed(5)) : null;

        // 6. Normalizar y validar estrictamente según crop_detected
        const isCrop = parsedResult.crop_detected ?? (
            parsedResult.health_score !== null &&
            (parsedResult.health_score ?? 0) > 0 &&
            (parsedResult.canopy_coverage_pct ?? 0) > 0
        );

        const finalHealthScore = isCrop ? (parsedResult.health_score ?? 80) : 0;
        const finalCanopy = isCrop ? (parsedResult.canopy_coverage_pct ?? 0) : 0;
        const finalGrowthDelta = isCrop
            ? (parsedResult.daily_growth_delta_pct ?? (prevCanopyCoverage !== null ? Number((finalCanopy - prevCanopyCoverage).toFixed(1)) : 0))
            : 0;
        const finalPosture = isCrop ? (parsedResult.leaf_posture || 'TURGID') : 'NONE';
        const finalLightStress = isCrop ? (parsedResult.light_stress || 'OPTIMAL') : 'NONE';
        const finalStage = isCrop ? (parsedResult.phenological_stage_detected || 'FLOWERING_MID') : 'NONE';
        const finalCircadian = isCrop ? (parsedResult.circadian_turgor_state || 'NORMAL_ASSIMILATION') : 'NONE';
        const finalBudCount = isCrop ? (parsedResult.bud_sites_count ?? 0) : 0;
        const finalEstYield = isCrop ? (parsedResult.estimated_yield_grams ?? 0) : 0;
        const finalHarvestReadiness = isCrop ? (parsedResult.harvest_readiness_pct ?? 0) : 0;
        const effectiveGrid = plantGrid;
        const trackingSummary: PlantGridLayout['last_tracking_summary'] | null = preTrackingSummary || plantGrid.last_tracking_summary || null;

        const soilMoistureBySensorId: Record<string, number | null> = {};
        if (Array.isArray(recentSoil)) {
            for (const s of recentSoil) {
                if (s?.sensor_id && typeof s.moisture_pct === 'number') {
                    soilMoistureBySensorId[s.sensor_id] = Number(s.moisture_pct);
                }
            }
        }

        const finalPerPlant = isCrop
            ? reconcilePerPlantAnalysis(effectiveGrid, parsedResult.per_plant_analysis, {
                  stage: finalStage,
                  health_score: finalHealthScore,
                  crop_detected: isCrop,
                  soilMoistureBySensorId,
                  historySnapshots
              })
            : [];

        const spatialMicroclimate = isCrop
            ? computeSpatialMicroclimateInsight(effectiveGrid, finalPerPlant)
            : null;
        const finalAdvisors: LifecycleAdvisors = isCrop && parsedResult.lifecycle_advisors ? parsedResult.lifecycle_advisors : {
            topping_lst_advice: 'Sin cultivo detectado en escena.',
            scrog_tucking_advice: 'Posicione la cámara sobre la malla SCROG para recibir guías de entrenamiento.',
            optimal_flip_advice: 'Pendiente de detección de dosel.',
            defoliation_advice: 'Sin follaje detectado para mapa de deshoje.',
            staggered_harvest_advice: 'Configure sus genéticas en la pestaña Mapa de Plantas.'
        };

        const planCorrelation: VisionPlanCorrelation | undefined = resolvedFertPlan
            ? evaluateVisionPlanCorrelation(
                  resolvedFertPlan,
                  {
                      health_score: finalHealthScore,
                      leaf_posture: finalPosture,
                      issues_detected: parsedResult.issues_detected || [],
                      deficiencies: parsedResult.deficiencies || [],
                      recommendations: parsedResult.recommendations || '',
                      created_at: new Date().toISOString()
                  }
              )
            : undefined;

        // 7. Guardar en la base de datos `core_image_analyses`
        try {
            const { data: inserted, error: insertError } = await adminSupabase.from('core_image_analyses').insert({
                batch_id: resolvedBatchId,
                image_urls: [imageUrl],
                health_score: finalHealthScore,
                issues_detected: parsedResult.issues_detected || [],
                recommendations: (parsedResult.diagnosis || '') + '\n\n' + (parsedResult.recommendations || ''),
                suggested_actions: parsedResult.suggested_actions || [],
                context_snapshot: {
                    ...contextDossier,
                    crop_detected: isCrop,
                    phenological_stage_detected: finalStage,
                    canopy_coverage_pct: finalCanopy,
                    daily_growth_delta_pct: finalGrowthDelta,
                    leaf_posture: finalPosture,
                    circadian_turgor_state: finalCircadian,
                    light_stress: finalLightStress,
                    photoperiod_audit: parsedResult.photoperiod_audit || 'LIGHTS_ON_OK',
                    bud_sites_count: finalBudCount,
                    estimated_yield_grams: finalEstYield,
                    harvest_readiness_pct: finalHarvestReadiness,
                    lifecycle_advisors: finalAdvisors,
                    per_plant_analysis: finalPerPlant,
                    deficiencies: parsedResult.deficiencies || [],
                    pests_detected: parsedResult.pests_detected || [],
                    tracking_summary: trackingSummary,
                    spatial_microclimate: spatialMicroclimate,
                    fertilization_plan_correlation: planCorrelation,
                    vision_model_used: visionModelUsed,
                    vision_tier: visionTier,
                    deep_audit_reason: deepAuditReason,
                    vision_cost_usd: visionCostUsd,
                    temporal_images_used: temporalImagesUsed
                }
            }).select();

            if (insertError) {
                console.error('[VisionAgentEngine] ❌ Error insertando en core_image_analyses:', insertError);
            } else {
                console.log('[VisionAgentEngine] ✅ Análisis v2.0 persistido en core_image_analyses:', inserted?.[0]?.id);
            }
        } catch (dbErr) {
            console.error('[VisionAgentEngine] Error al guardar en core_image_analyses:', dbErr);
        }

        const analysisResultObj: VisionAnalysisResult = {
            ...parsedResult,
            crop_detected: isCrop,
            phenological_stage_detected: finalStage,
            health_score: finalHealthScore,
            canopy_coverage_pct: finalCanopy,
            daily_growth_delta_pct: finalGrowthDelta,
            leaf_posture: finalPosture,
            circadian_turgor_state: finalCircadian,
            light_stress: finalLightStress,
            bud_sites_count: finalBudCount,
            estimated_yield_grams: finalEstYield,
            harvest_readiness_pct: finalHarvestReadiness,
            lifecycle_advisors: finalAdvisors,
            per_plant_analysis: finalPerPlant,
            tracking_summary: trackingSummary,
            spatial_microclimate: spatialMicroclimate,
            fertilization_plan_correlation: planCorrelation,
            vision_model_used: visionModelUsed,
            vision_tier: visionTier,
            deep_audit_reason: deepAuditReason,
            vision_cost_usd: visionCostUsd,
            temporal_images_used: temporalImagesUsed
        };

        if (!options?.skipAutoTrack) {
            await this.evaluateAndSendVisionWhatsAppAlerts(analysisResultObj);
        }
        await checkAndAlertOpenRouterSpend(true).catch(() => {});

        return analysisResultObj;
    }

    private static getLatestCaptureOnDisk(): { name: string; fullPath: string; publicUrl: string; base64Data: string } | null {
        const capturesDir = fs.existsSync('/var/www/captures/crop_vision')
            ? '/var/www/captures/crop_vision'
            : path.join(process.cwd(), 'public', 'captures');

        if (!fs.existsSync(capturesDir)) return null;

        const files = fs.readdirSync(capturesDir)
            .filter(f => (f.endsWith('.jpg') || f.endsWith('.jpeg') || f.endsWith('.png')) && !f.includes('foto_prueba'))
            .map(f => ({
                name: f,
                fullPath: path.join(capturesDir, f),
                mtime: fs.statSync(path.join(capturesDir, f)).mtime.getTime()
            }))
            .sort((a, b) => b.mtime - a.mtime);

        if (files.length === 0) return null;

        const latestFile = files[0];
        const buffer = fs.readFileSync(latestFile.fullPath);
        return {
            name: latestFile.name,
            fullPath: latestFile.fullPath,
            publicUrl: `/captures/${latestFile.name}`,
            base64Data: `data:image/jpeg;base64,${buffer.toString('base64')}`
        };
    }

    /**
     * Re-analiza la captura cenital más reciente en disco utilizando el mapa espacial actual (plant_grid.json).
     */
    private static getCapturesDirectory(): string {
        return fs.existsSync('/var/www/captures/crop_vision')
            ? '/var/www/captures/crop_vision'
            : path.join(process.cwd(), 'public', 'captures');
    }

    private static loadDeepAuditState(): { last_daily_deep_ms: number; last_reactive_deep_ms: number } {
        try {
            const statePath = path.join(this.getCapturesDirectory(), 'vision_deep_audit_state.json');
            if (fs.existsSync(statePath)) {
                return JSON.parse(fs.readFileSync(statePath, 'utf8'));
            }
        } catch {}
        return { last_daily_deep_ms: 0, last_reactive_deep_ms: 0 };
    }

    private static saveDeepAuditState(state: { last_daily_deep_ms: number; last_reactive_deep_ms: number }): void {
        try {
            const dir = this.getCapturesDirectory();
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
                path.join(dir, 'vision_deep_audit_state.json'),
                JSON.stringify(state, null, 2),
                'utf8'
            );
        } catch {}
    }

    private static findHistoricalReferenceImages(excludeFilename?: string): Array<{ label: string; dataUrl: string }> {
        try {
            const capturesDir = this.getCapturesDirectory();
            if (!fs.existsSync(capturesDir)) return [];

            const now = Date.now();
            const entries = fs.readdirSync(capturesDir)
                .filter(f => f.startsWith('cenital_') && /.(jpg|jpeg|png)$/i.test(f) && f !== excludeFilename)
                .map(f => {
                    const fullPath = path.join(capturesDir, f);
                    const stat = fs.statSync(fullPath);
                    return {
                        name: f,
                        fullPath,
                        mtimeMs: stat.mtimeMs,
                        size: stat.size
                    };
                })
                // Descartar fotos oscuras/nocturnas (< 45 KB) para comparar solo dosel iluminado
                .filter(item => item.size >= 45000);

            const pickClosest = (minAgeH: number, maxAgeH: number, targetAgeH: number) => {
                const candidates = entries
                    .map(e => ({ ...e, ageH: (now - e.mtimeMs) / 3600000 }))
                    .filter(e => e.ageH >= minAgeH && e.ageH <= maxAgeH)
                    .sort((a, b) => Math.abs(a.ageH - targetAgeH) - Math.abs(b.ageH - targetAgeH));
                return candidates[0] || null;
            };

            const ref72 = pickClosest(52, 96, 72);
            const ref24 = pickClosest(16, 36, 24);
            const selected: Array<{ label: string; dataUrl: string }> = [];

            for (const [labelPrefix, item] of [
                ['[REFERENCIA HACE ~72H]', ref72] as const,
                ['[REFERENCIA HACE ~24H]', ref24] as const
            ]) {
                if (!item) continue;
                const buf = fs.readFileSync(item.fullPath);
                selected.push({
                    label: `${labelPrefix} (${item.name})`,
                    dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`
                });
            }
            return selected;
        } catch (err) {
            console.warn('[VisionAgentEngine] No se pudieron leer capturas históricas para comparación:', err);
            return [];
        }
    }

    /**
     * Ejecuta una Auditoría Agronómica Profunda (Nivel 2 con razonamiento y comparación 24h/72h)
     * sobre la última captura disponible en disco.
     */
    static async runDeepAuditOnLatestCapture(): Promise<VisionAnalysisResult | null> {
        try {
            const latest = this.getLatestCaptureOnDisk();
            if (!latest) return null;

            console.log(`[VisionAgentEngine] 🧠 Ejecutando Auditoría Profunda manual sobre ${latest.name}...`);
            return await this.analyzeCenitalCapture(latest.base64Data, latest.publicUrl, undefined, {
                skipAutoTrack: true,
                forceDeepAudit: true,
                deepAuditReason: 'MANUAL'
            });
        } catch (err: any) {
            console.error('[VisionAgentEngine] Error en runDeepAuditOnLatestCapture:', err.message);
            return null;
        }
    }

    static async reanalyzeLatestCaptureWithCurrentGrid(): Promise<VisionAnalysisResult | null> {
        try {
            const latest = this.getLatestCaptureOnDisk();
            if (!latest) return null;

            console.log(`[VisionAgentEngine] 🔄 Re-analizando captura ${latest.name} con el mapa espacial actualizado...`);
            return await this.analyzeCenitalCapture(latest.base64Data, latest.publicUrl);
        } catch (err: any) {
            console.error('[VisionAgentEngine] Error en reanalyzeLatestCaptureWithCurrentGrid:', err.message);
            return null;
        }
    }

    /**
     * Escanea la captura cenital más reciente para auto-detectar todas las macetas, cúpulas y plantas,
     * emparejarlas contra las zonas existentes (moviendo etiquetas si rotaron macetas) o creando nuevas zonas.
     */
    private static async detectContainersBlind(
        formattedImageData: string
    ): Promise<{ crop_detected: boolean; detected_plants: DetectedPlantBox[] }> {
        const detectPrompt = `Detect EVERY real, physically present individual cannabis plant pot OR transparent plastic bottle humidity dome in this overhead (top-down) grow tent photo.
Do NOT guess a grid or assume any fixed count. Count ONLY what is physically visible right now.

TWO VALID PLANT UNIT TYPES:
1. OPEN SMALL SQUARE/ROUND POTS WITHOUT DOMES (for example small green, orange, black, pink, or colored nursery pots containing green cannabis seedlings/plants with visible green leaves). Do NOT miss smaller open pots sitting near domes!
2. TRANSPARENT PLASTIC BOTTLE DOMES (cut clear plastic bottles placed over pots, often with condensation or green leaves inside).

DETECTION & EXCLUSION RULES:
- ONE-BOX-PER-UNIT: A transparent bottle dome placed over a pot is ONE SINGLE unit — NEVER output two overlapping boxes for the dome and its inner pot/soil.
- ADJACENT UNITS: When multiple open pots or domes sit close together in rows on a tray, give each separate pot/dome its own tight box without merging neighbors.
- TIGHT BOXES: Draw box_2d tightly around the single plant/pot or single bottle dome only.
- STRICT EXCLUSIONS: If the right-side cardboard tray (or any cardboard surface) is empty or has only loose soil crumbs, return ZERO boxes there. NEVER detect black clip fans, wooden tent posts/beams, white styrofoam blocks, cables, reflective silver mylar walls/folds, shadows, or empty cardboard as plants.

Return ONLY valid JSON with accurate count matching detected_plants.length, sorted top-to-bottom then left-to-right:
{
  "crop_detected": true,
  "count": 1,
  "detected_plants": [
    {
      "box_2d": [ymin, xmin, ymax, xmax],
      "visual_label_read": null,
      "dome_detected": true,
      "dome_status": "OPTIMAL_HUMIDITY",
      "visual_substrate_moisture": "MOIST_OPTIMAL",
      "estimated_canopy_share_pct": 12,
      "pot_description": "maceta cuadrada naranja sin domo / domo transparente con plántula",
      "notes": "observación física breve en español"
    }
  ]
}

Estimate "estimated_canopy_share_pct" realistically (integer 3..65) per unit based on visible green leaf area, set dome_detected=false when a pot has NO bottle dome over it, and use integer coordinates [ymin, xmin, ymax, xmax] normalized 0..1000 (0=top/left, 1000=bottom/right).`;

        return await this.callVisionModel<{ crop_detected: boolean; detected_plants: DetectedPlantBox[] }>(
            detectPrompt,
            formattedImageData,
            'spatial'
        );
    }

    static async autoDetectAndTrackPlants(options?: { replaceAll?: boolean }): Promise<{
        success: boolean;
        grid: PlantGridLayout;
        tracking: ReturnType<typeof reconcileSpatialTracking>;
        analysis: VisionAnalysisResult | null;
        error?: string;
    }> {
        const currentGrid = loadPlantGrid();
        const latest = this.getLatestCaptureOnDisk();
        if (!latest) {
            return {
                success: false,
                grid: currentGrid,
                tracking: {
                    updatedGrid: currentGrid,
                    movedCount: 0,
                    matchedCount: 0,
                    addedZones: [],
                    missingZones: [],
                    summaryMessage: 'No hay capturas cenitales disponibles en disco para auto-detectar plantas.'
                },
                analysis: null,
                error: 'No hay capturas cenitales disponibles en disco.'
            };
        }

        const detRes = await this.detectContainersBlind(latest.base64Data);

        if (!detRes?.crop_detected || !Array.isArray(detRes.detected_plants) || detRes.detected_plants.length === 0) {
            return {
                success: false,
                grid: currentGrid,
                tracking: {
                    updatedGrid: currentGrid,
                    movedCount: 0,
                    matchedCount: 0,
                    addedZones: [],
                    missingZones: [],
                    summaryMessage: 'La IA no detectó macetas ni plantas visibles en la captura actual.'
                },
                analysis: null,
                error: 'No se detectaron plantas en la imagen actual.'
            };
        }

        const tracking = reconcileSpatialTracking(currentGrid, detRes.detected_plants, {
            forceSnap: true,
            allowAddNew: currentGrid.auto_add_remove_zones !== false,
            markMissing: true,
            replaceAll: Boolean(options?.replaceAll),
            maxMatchDistancePct: 28
        });

        const savedGrid = savePlantGrid(tracking.updatedGrid);
        console.log(`[VisionAgentEngine] 🎯 Auto-Detección Visual Ciega sobre ${latest.name}: ${tracking.summaryMessage}`);

        const analysis = await this.analyzeCenitalCapture(latest.base64Data, latest.publicUrl, undefined, {
            skipAutoTrack: true,
            preDetectedBoxes: detRes.detected_plants
        });

        return {
            success: true,
            grid: savedGrid,
            tracking,
            analysis
        };
    }

    private static async evaluateAndSendVisionWhatsAppAlerts(analysis: VisionAnalysisResult): Promise<void> {
        try {
            if (!analysis.crop_detected) return;

            const alerts: Array<{ key: string; text: string }> = [];

            if (analysis.photoperiod_audit === 'LIGHT_LEAK_ALERT') {
                alerts.push({
                    key: 'light_leak',
                    text: '🚨 *Fuga lumínica nocturna* detectada en carpa durante ciclo oscuro.'
                });
            }

            if (analysis.light_stress === 'HEAT_TACOING' || analysis.light_stress === 'LIGHT_BLEACHING') {
                alerts.push({
                    key: `light_${analysis.light_stress}`,
                    text: `☀️ *Estrés lumínico/térmico (${analysis.light_stress})*: revisar distancia de luminaria.`
                });
            }

            if (analysis.leaf_posture === 'DROOPING' || analysis.leaf_posture === 'CLAWING') {
                alerts.push({
                    key: `posture_${analysis.leaf_posture}`,
                    text: `🍂 *Postura foliar anómala (${analysis.leaf_posture})* detectada en el dosel.`
                });
            }

            const touchingDomePlants = (analysis.per_plant_analysis || []).filter(
                p => p.dome_detected && p.dome_status === 'LEAVES_TOUCHING_REMOVE_SOON'
            );
            if (touchingDomePlants.length > 0) {
                alerts.push({
                    key: 'dome_touch',
                    text: `🫧 *Domo por retirar*: ${touchingDomePlants.map(p => p.zone_id).join(', ')} tienen hojas tocando la cúpula.`
                });
            }

            const overwatered = (analysis.per_plant_analysis || []).filter(
                p => p.soil_sensor_audit === 'OVERWATERING_RISK'
            );
            if (overwatered.length > 0) {
                alerts.push({
                    key: 'overwatering',
                    text: `💦 *Riesgo de sobrerriego/asfixia radicular*: ${overwatered.map(p => p.zone_id).join(', ')}.`
                });
            }

            const criticalHealth = (analysis.per_plant_analysis || []).filter(
                p => p.presence_status !== 'MISSING' && p.health_score > 0 && p.health_score < 68
            );
            if (criticalHealth.length > 0) {
                alerts.push({
                    key: 'low_health',
                    text: `🩺 *Score de salud bajo (<68)* en: ${criticalHealth.map(p => `${p.zone_id} (${p.health_score}/100)`).join(', ')}.`
                });
            }

            if (alerts.length === 0) return;

            const cooldownPath = fs.existsSync('/var/www/captures') || process.platform === 'linux'
                ? '/var/www/captures/crop_vision/vision_wa_cooldown.json'
                : path.join(process.cwd(), 'public', 'captures', 'vision_wa_cooldown.json');

            let cooldowns: Record<string, number> = {};
            try {
                if (fs.existsSync(cooldownPath)) {
                    cooldowns = JSON.parse(fs.readFileSync(cooldownPath, 'utf8'));
                }
            } catch {}

            const now = Date.now();
            const COOLDOWN_MS = 4 * 3600 * 1000; // 4 horas
            const activeAlerts = alerts.filter(a => !cooldowns[a.key] || (now - cooldowns[a.key]) >= COOLDOWN_MS);
            if (activeAlerts.length === 0) return;

            for (const a of activeAlerts) {
                cooldowns[a.key] = now;
            }
            try {
                fs.mkdirSync(path.dirname(cooldownPath), { recursive: true });
                fs.writeFileSync(cooldownPath, JSON.stringify(cooldowns, null, 2), 'utf8');
            } catch {}

            const message = `👁️ *Alerta Visión IA — Cultivo Carpa*\n${activeAlerts.map(a => `• ${a.text}`).join('\n')}\n\n📊 Score global: ${analysis.health_score ?? '-'}/100`;

            await fetch('http://127.0.0.1:5007/send-message', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phone: '5491156548820@c.us', message }),
                signal: AbortSignal.timeout(3000)
            });
            console.log('[VisionAgentEngine] 📲 Alerta crítica enviada a WhatsApp:', activeAlerts.map(a => a.key).join(', '));
        } catch (err: any) {
            console.warn('[VisionAgentEngine] Aviso WhatsApp omitido (servicio local no disponible):', err?.message || err);
        }
    }

    private static async callVisionModel<T>(
        prompt: string,
        formattedImageData: string,
        profile: 'spatial' | 'diagnosis_hourly' | 'diagnosis_deep' = 'diagnosis_hourly',
        extraImages: Array<{ label: string; dataUrl: string }> = []
    ): Promise<T> {
        const res = await this.callVisionModelWithMeta<T>(prompt, formattedImageData, profile, extraImages);
        return res.data;
    }

    private static async callVisionModelWithMeta<T>(
        prompt: string,
        formattedImageData: string,
        profile: 'spatial' | 'diagnosis_hourly' | 'diagnosis_deep' = 'diagnosis_hourly',
        extraImages: Array<{ label: string; dataUrl: string }> = []
    ): Promise<{ data: T; modelUsed: string; costUsd: number | null }> {
        const openRouterKey = process.env.OPENROUTER_API_KEY || '';
        const geminiKey = process.env.GEMINI_API_KEY || '';

        const tryGeminiDirect = async (
            models: string[]
        ): Promise<{ result: { data: T; modelUsed: string; costUsd: number | null } | null; lastErr: any }> => {
            if (!geminiKey) return { result: null, lastErr: null };
            let lastErr: any = null;
            for (const modelName of models) {
                try {
                    const data = await this.fallbackGemini<T>(prompt, formattedImageData, geminiKey, modelName, extraImages);
                    console.log(`[VisionAgentEngine] ✅ Gemini directo (${profile}) respondió con ${modelName} (cost=$0.00000)`);
                    return { result: { data, modelUsed: `direct:${modelName}`, costUsd: 0 }, lastErr: null };
                } catch (err: any) {
                    lastErr = err;
                    console.warn(
                        `[VisionAgentEngine] Gemini directo (${modelName}) falló para ${profile}, intentando respaldo:`,
                        err?.message || err
                    );
                }
            }
            return { result: null, lastErr };
        };

        const tryOpenRouter = async (): Promise<{
            result: { data: T; modelUsed: string; costUsd: number | null } | null;
            lastErr: any;
        }> => {
            if (!openRouterKey) return { result: null, lastErr: null };

            const openRouterCandidates: Array<{
                model: string;
                reasoning: { effort: 'none' | 'minimal' | 'low' | 'medium' };
            }> =
                profile === 'spatial'
                    ? [
                          { model: 'google/gemini-3.5-flash-lite', reasoning: { effort: 'minimal' } },
                          { model: 'google/gemini-3-flash-preview', reasoning: { effort: 'minimal' } },
                          { model: 'qwen/qwen3.7-plus', reasoning: { effort: 'none' } }
                      ]
                    : profile === 'diagnosis_deep'
                    ? [
                          { model: 'google/gemini-3.8-flash', reasoning: { effort: 'medium' } },
                          { model: 'google/gemini-3.1-pro-preview', reasoning: { effort: 'low' } },
                          { model: 'google/gemini-3-flash-preview', reasoning: { effort: 'low' } }
                      ]
                    : [
                          { model: 'google/gemini-3.5-flash-lite', reasoning: { effort: 'minimal' } },
                          { model: 'qwen/qwen3.7-plus', reasoning: { effort: 'none' } },
                          { model: 'google/gemini-3-flash-preview', reasoning: { effort: 'minimal' } }
                      ];

            const contentParts: any[] = [{ type: 'text', text: prompt }];
            for (const ref of extraImages) {
                contentParts.push({ type: 'text', text: ref.label });
                contentParts.push({ type: 'image_url', image_url: { url: ref.dataUrl } });
            }
            if (extraImages.length > 0) {
                contentParts.push({ type: 'text', text: '[IMAGEN ACTUAL / PRESENTE]' });
            }
            contentParts.push({ type: 'image_url', image_url: { url: formattedImageData } });

            let lastErr: any = null;
            for (const candidate of openRouterCandidates) {
                try {
                    const aiResponse = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${openRouterKey}`,
                            'HTTP-Referer': 'https://cannabiscrm.com',
                            'X-Title': 'CRM Cannabis Vision Agent v4',
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            model: candidate.model,
                            temperature: 0.1,
                            reasoning: candidate.reasoning,
                            messages: [{ role: 'user', content: contentParts }],
                            response_format: { type: 'json_object' }
                        })
                    });

                    if (!aiResponse.ok) {
                        const err = await aiResponse.text();
                        throw new Error(`OpenRouter Error [${candidate.model}] (${aiResponse.status}): ${err}`);
                    }

                    const json = await aiResponse.json();
                    let rawText = json.choices?.[0]?.message?.content || '{}';
                    rawText = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
                    const parsed = JSON.parse(rawText) as T;
                    const costUsd = json.usage?.cost !== undefined ? Number(json.usage.cost) : null;
                    const costLabel = costUsd !== null ? `${costUsd.toFixed(5)}` : 'n/a';
                    console.log(`[VisionAgentEngine] ✅ OpenRouter (${profile}) respondió con ${candidate.model} (cost=${costLabel})`);
                    return { result: { data: parsed, modelUsed: candidate.model, costUsd }, lastErr: null };
                } catch (err: any) {
                    lastErr = err;
                    console.warn(
                        `[VisionAgentEngine] Candidato OpenRouter (${candidate.model}) falló, intentando siguiente:`,
                        err?.message || err
                    );
                }
            }
            return { result: null, lastErr };
        };

        // Híbrido:
        // - Nivel 1 ('spatial' y 'diagnosis_hourly'): Gemini gratuito primero ($0) -> respaldo OpenRouter.
        // - Nivel 2 ('diagnosis_deep'): OpenRouter primero (modelos Pro/3.8 con razonamiento) -> respaldo Gemini directo.
        if (profile === 'spatial' || profile === 'diagnosis_hourly') {
            const gAttempt = await tryGeminiDirect(['gemini-2.5-flash', 'gemini-3-flash-preview']);
            if (gAttempt.result) return gAttempt.result;

            const orAttempt = await tryOpenRouter();
            if (orAttempt.result) return orAttempt.result;

            if (orAttempt.lastErr) throw orAttempt.lastErr;
            if (gAttempt.lastErr) throw gAttempt.lastErr;
        } else {
            const orAttempt = await tryOpenRouter();
            if (orAttempt.result) return orAttempt.result;

            const gAttempt = await tryGeminiDirect(['gemini-3.8-flash', 'gemini-3-flash-preview']);
            if (gAttempt.result) return gAttempt.result;

            if (gAttempt.lastErr) throw gAttempt.lastErr;
            if (orAttempt.lastErr) throw orAttempt.lastErr;
        }

        throw new Error('No hay API Keys de visión disponibles (GEMINI_API_KEY u OPENROUTER_API_KEY faltantes)');
    }

    private static async fallbackGemini<T>(
        prompt: string,
        base64Url: string,
        apiKey: string,
        modelName = 'gemini-2.5-flash',
        extraImages: Array<{ label: string; dataUrl: string }> = []
    ): Promise<T> {
        if (!apiKey) throw new Error('GEMINI_API_KEY no disponible');

        const splitDataUrl = (url: string) => {
            const parts = url.split(';base64,');
            return {
                mime_type: parts[0].replace('data:', '') || 'image/jpeg',
                data: parts[1] || ''
            };
        };

        const geminiParts: any[] = [{ text: prompt }];
        for (const ref of extraImages) {
            geminiParts.push({ text: ref.label });
            geminiParts.push({ inline_data: splitDataUrl(ref.dataUrl) });
        }
        if (extraImages.length > 0) {
            geminiParts.push({ text: '[IMAGEN ACTUAL / PRESENTE]' });
        }
        geminiParts.push({ inline_data: splitDataUrl(base64Url) });

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: geminiParts }],
                generationConfig: {
                    temperature: 0.1,
                    response_mime_type: 'application/json'
                }
            })
        });

        if (!res.ok) {
            const err = await res.text();
            throw new Error(`Gemini API Error [${modelName}] (${res.status}): ${err}`);
        }

        const json = await res.json();
        const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const cleanText = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
        return JSON.parse(cleanText) as T;
    }
}
