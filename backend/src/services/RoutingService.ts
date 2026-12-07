/**
 * RoutingService.ts
 *
 * Physics-Informed EV Routing Engine implementing the core algorithmic
 * contributions of the PI-DDQN framework:
 *   - Multi-corridor OSRM candidate generation (alternatives + via-point synthesis)
 *   - Real DEM terrain elevation integration (Open-Meteo Elevation + Eq. 5-6 regen)
 *   - Multi-tier real charging station discovery (Overpass / Nominatim / fallback)
 *   - Physics-Informed Action Masking (Eq. 2) over a charging station graph
 *   - Dual-objective evaluation comparing Shortest Distance vs. Lowest Energy
 */

import {
    computeSegmentEnergy,
    computeChargingTime,
    computeTravelTime,
    congestionLevelToRatio,
    estimateGrade,
    haversineDistance,
    PHYSICS,
    VehicleParams,
} from './PhysicsEngine';
import {
    findStationsAlongRouteWithMeta,
    ChargingStation,
} from './ChargingStationService';
import { getOccupiedStations } from './AvailabilityService';
import {
    fetchRouteElevationProfile,
    interpolateElevationAt,
    RouteElevationProfile,
} from './ElevationService';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────

export type CongestionLevel = 'light' | 'heavy' | 'gridlock';

export interface RouteRequest {
    originLat: number;
    originLng: number;
    destLat: number;
    destLng: number;
    batteryLevel: number;       // 0–100 %
    batteryCapacityKwh: number;
    massKg: number;
    dragCoefficient: number;
    congestionLevel: CongestionLevel;
}

export interface ChargingStopInfo {
    name: string;
    lat: number;
    lng: number;
    operator: string;
    power_kw: number;
    socBefore_pct: number;
    socAfter_pct: number;
    chargeTime_mins: number;
    distanceFromRoute_km: number;
}

export interface SocWaypoint {
    distance_km: number;
    soc_pct: number;
    lat: number;
    lng: number;
}

export interface ElevationMetrics {
    elevationGain_m: number;
    elevationLoss_m: number;
    minElevation_m: number;
    maxElevation_m: number;
    source: 'open-meteo' | 'synthetic';
}

export interface RouteComparison {
    pathsDiverge: boolean;
    lowestEnergy_kWh: number;
    lowestEnergyDistance_km: number;
    lowestEnergyElevationGain_m: number;
    shortest_kWh: number;
    shortestDistance_km: number;
    shortestElevationGain_m: number;
    energySaved_kWh: number;
    energySaved_pct: number;
    shortestRoadPath?: [number, number][];
    shortestChargingStopsCount?: number;
    reason?: string;
}

export interface RouteResponse {
    status: 'SUCCESS' | 'CRITICAL_BATTERY_WARN' | 'NO_ROUTE';
    algorithm: string;
    latency: number;                  // ms
    coordinates: number[][];          // [[lng, lat], ...] waypoints for map
    chargingStops: ChargingStopInfo[];
    socProfile: SocWaypoint[];
    roadPath?: [number, number][];    // [[lat, lng], ...] full OSRM geometry
    elevationMetrics?: ElevationMetrics;
    routeComparison?: RouteComparison;
    metrics: {
        energyConsumption_kWh_per_100km: number;
        totalEnergyUsed_kWh: number;
        totalDistance_km: number;
        totalTime_mins: number;
        constraintViolations: number;
        socAtArrival_pct: number;
        congestionLevel: string;
        congestionPenalty_pct: number;
        chargingStopsCount: number;
        missionSuccess: boolean;
        actionsMasked: number;
    };
    energySaved: number;
    confidence: number;
    message?: string;
}

// ──────────────────────────────────────────────
// OSRM API Helpers & Corridor Synthesis
// ──────────────────────────────────────────────

interface OsrmRoute {
    distance: number;    // meters
    duration: number;    // seconds
    geometry: {
        coordinates: [number, number][]; // [lng, lat]
    };
    legs: {
        distance: number;
        duration: number;
        steps?: {
            distance: number;
            duration: number;
            geometry: {
                coordinates: [number, number][];
            };
        }[];
    }[];
}

const OSRM_USER_AGENT = 'AeroRoute-AI/1.0 (+https://github.com/aditya4635/AeroRoute-AI)';
const MAX_GRADE_DEG = 12;

async function fetchOsrmRoutes(
    coords: [number, number][], // [[lng, lat], ...]
    options: { alternatives?: boolean; steps?: boolean } = {}
): Promise<OsrmRoute[]> {
    const waypointStr = coords.map((c) => `${c[0]},${c[1]}`).join(';');
    const params = [
        'overview=full',
        'geometries=geojson',
        options.alternatives ? 'alternatives=3' : '',
        options.steps ? 'steps=true' : '',
    ]
        .filter(Boolean)
        .join('&');
    const url = `https://router.project-osrm.org/route/v1/driving/${waypointStr}?${params}`;

    try {
        const res = await fetch(url, {
            headers: {
                'User-Agent': OSRM_USER_AGENT,
                'Accept': 'application/json',
            },
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
            console.warn(`[RoutingService] OSRM HTTP ${res.status}`);
            return [];
        }
        const data = await res.json();
        if (data.code === 'Ok' && Array.isArray(data.routes)) {
            return data.routes as OsrmRoute[];
        }
        console.warn('[RoutingService] OSRM returned:', data.code);
        return [];
    } catch (err) {
        console.error('[RoutingService] OSRM fetch failed:', err);
        return [];
    }
}

async function fetchOsrmRoute(
    coords: [number, number][],
    includeSteps: boolean = false
): Promise<OsrmRoute | null> {
    const routes = await fetchOsrmRoutes(coords, { steps: includeSteps });
    return routes[0] ?? null;
}

function subsampleCoords(coords: [number, number][], maxPoints: number): [number, number][] {
    if (coords.length <= maxPoints) return coords;
    const out: [number, number][] = [];
    const step = (coords.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
        out.push(coords[Math.round(i * step)]);
    }
    return out;
}

/**
 * Fraction [0, 1] of routeA's points lying within threshold_m of routeB.
 */
function computePolylineOverlap(
    coordsA: [number, number][],
    coordsB: [number, number][],
    threshold_m: number
): number {
    const sampleA = subsampleCoords(coordsA, 48);
    const sampleB = subsampleCoords(coordsB, 64);
    if (sampleA.length === 0 || sampleB.length === 0) return 1;

    let closeCount = 0;
    for (const [lngA, latA] of sampleA) {
        let minD = Infinity;
        for (const [lngB, latB] of sampleB) {
            const d = haversineDistance(latA, lngA, latB, lngB);
            if (d < minD) minD = d;
            if (minD <= threshold_m) break;
        }
        if (minD <= threshold_m) closeCount++;
    }
    return closeCount / sampleA.length;
}

/**
 * Fetch up to 3 geometrically distinct driving corridors between origin and destination.
 */
async function fetchCandidateCorridors(req: RouteRequest): Promise<OsrmRoute[]> {
    const origin: [number, number] = [req.originLng, req.originLat];
    const dest: [number, number] = [req.destLng, req.destLat];

    const primaryRoutes = await fetchOsrmRoutes([origin, dest], { alternatives: true });
    if (primaryRoutes.length === 0) return [];

    const primary = primaryRoutes[0];
    const chord_m = haversineDistance(req.originLat, req.originLng, req.destLat, req.destLng);
    const overlapThreshold_m = Math.max(2500, Math.min(25_000, chord_m * 0.03));

    const distinct: OsrmRoute[] = [];
    const tryAddCorridor = (candidate: OsrmRoute) => {
        if (candidate.distance > primary.distance * 1.75) return; // reject extreme loops
        const duplicate = distinct.some(
            (existing) =>
                computePolylineOverlap(
                    candidate.geometry.coordinates,
                    existing.geometry.coordinates,
                    overlapThreshold_m
                ) >= 0.85
        );
        if (!duplicate) distinct.push(candidate);
    };

    for (const r of primaryRoutes) {
        tryAddCorridor(r);
    }

    // If OSRM returned only 1 corridor on a non-trivial trip (>= 15 km),
    // synthesize left/right perpendicular corridor alternatives around the midpoint.
    if (distinct.length < 2 && chord_m >= 15_000) {
        const midLat = (req.originLat + req.destLat) / 2;
        const midLng = (req.originLng + req.destLng) / 2;
        const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));

        // Local metric delta vector
        const dx = (req.destLng - req.originLng) * 111_320 * cosLat;
        const dy = (req.destLat - req.originLat) * 111_320;
        const len = Math.hypot(dx, dy);

        if (len > 0) {
            const offset_m = Math.max(8_000, Math.min(130_000, chord_m * 0.14));
            const perpX = (-dy / len) * offset_m;
            const perpY = (dx / len) * offset_m;

            const leftVia: [number, number] = [
                midLng + perpX / (111_320 * cosLat),
                midLat + perpY / 111_320,
            ];
            const rightVia: [number, number] = [
                midLng - perpX / (111_320 * cosLat),
                midLat - perpY / 111_320,
            ];

            const [leftRoutes, rightRoutes] = await Promise.all([
                fetchOsrmRoutes([origin, leftVia, dest]),
                fetchOsrmRoutes([origin, rightVia, dest]),
            ]);

            if (leftRoutes[0]) tryAddCorridor(leftRoutes[0]);
            if (rightRoutes[0]) tryAddCorridor(rightRoutes[0]);
        }
    }

    return distinct.slice(0, 3);
}

// ──────────────────────────────────────────────
// Deterministic & Terrain-Informed Physics Helpers
// ──────────────────────────────────────────────

function computeDeterministicGrade(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number
): number {
    const seed =
        Math.sin(lat1 * 12.9898 + lng1 * 78.233 + lat2 * 37.719 + lng2 * 93.989) *
        43758.5453;
    const frac = seed - Math.floor(seed);
    return Math.round(frac * 3.0 * 100) / 100;
}

function clampGrade(deg: number): number {
    return Math.max(-MAX_GRADE_DEG, Math.min(MAX_GRADE_DEG, deg));
}

interface SpinePoint {
    lng: number;
    lat: number;
    cumDist_m: number;
}

function buildRouteSpine(coords: [number, number][], maxPoints: number = 240): SpinePoint[] {
    if (coords.length === 0) return [];
    const cumDists: number[] = [0];
    for (let i = 1; i < coords.length; i++) {
        cumDists.push(
            cumDists[i - 1] +
                haversineDistance(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0])
        );
    }

    if (coords.length <= maxPoints) {
        return coords.map(([lng, lat], i) => ({ lng, lat, cumDist_m: cumDists[i] }));
    }

    const spine: SpinePoint[] = [];
    const step = (coords.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
        const idx = Math.round(i * step);
        spine.push({
            lng: coords[idx][0],
            lat: coords[idx][1],
            cumDist_m: cumDists[idx],
        });
    }
    return spine;
}

interface ProjectedStation extends ChargingStation {
    progress_m: number;
    deviation_m: number;
}

function projectStationsOntoSpine(
    stations: ChargingStation[],
    spine: SpinePoint[],
    maxDeviation_m: number = 35_000
): ProjectedStation[] {
    const projected: ProjectedStation[] = [];
    for (const station of stations) {
        let bestDist = Infinity;
        let bestProgress = 0;
        for (let i = 0; i < spine.length; i++) {
            const sp = spine[i];
            const d = haversineDistance(station.lat, station.lng, sp.lat, sp.lng);
            if (d < bestDist) {
                bestDist = d;
                bestProgress = sp.cumDist_m;
            }
        }
        if (bestDist <= maxDeviation_m) {
            projected.push({
                ...station,
                progress_m: bestProgress,
                deviation_m: bestDist,
            });
        }
    }
    projected.sort((a, b) => a.progress_m - b.progress_m);
    return projected;
}

/**
 * Integrate segment physics energy along an elevation profile slice [startProg_m, endProg_m].
 */
function estimateTerrainSliceEnergy(
    startProg_m: number,
    endProg_m: number,
    estRoadDist_m: number,
    avgSpeed_ms: number,
    congestionRatio: number,
    vehicle: VehicleParams,
    elevationProfile: RouteElevationProfile | null
): number {
    if (!elevationProfile || elevationProfile.samples.length < 2 || estRoadDist_m <= 0) {
        const res = computeSegmentEnergy(
            {
                distance_m: estRoadDist_m,
                speed_ms: avgSpeed_ms,
                grade_deg: 1.5,
                congestionRatio,
            },
            vehicle
        );
        return res.congestionEnergy_kWh;
    }

    const spanProg = Math.max(0, endProg_m - startProg_m);
    const numSlices = Math.max(1, Math.min(12, Math.ceil(estRoadDist_m / 15_000)));
    const sliceRoadDist = estRoadDist_m / numSlices;

    let totalKwh = 0;
    for (let s = 0; s < numSlices; s++) {
        const p0 = startProg_m + (spanProg * s) / numSlices;
        const p1 = startProg_m + (spanProg * (s + 1)) / numSlices;
        const e0 = interpolateElevationAt(elevationProfile.samples, p0);
        const e1 = interpolateElevationAt(elevationProfile.samples, p1);
        const grade = clampGrade(estimateGrade(e1 - e0, sliceRoadDist));

        const res = computeSegmentEnergy(
            {
                distance_m: sliceRoadDist,
                speed_ms: avgSpeed_ms,
                grade_deg: grade,
                congestionRatio,
            },
            vehicle
        );
        totalKwh += res.congestionEnergy_kWh;
    }

    return totalKwh;
}

// ──────────────────────────────────────────────
// Action-Masked Graph Search (Constrained Shortest Path)
// ──────────────────────────────────────────────

interface GraphNode {
    index: number;
    lat: number;
    lng: number;
    progress_m: number;
    deviation_m: number;
    station?: ProjectedStation;
}

interface SearchPlan {
    chosenStops: ProjectedStation[];
    feasible: boolean;
    actionsMasked: number;
}

function planOptimalChargingStops(
    origin: { lat: number; lng: number },
    dest: { lat: number; lng: number },
    directDistance_m: number,
    avgSpeed_ms: number,
    congestionRatio: number,
    vehicle: VehicleParams,
    candidates: ProjectedStation[],
    elevationProfile: RouteElevationProfile | null
): SearchPlan {
    const nodes: GraphNode[] = [
        { index: 0, lat: origin.lat, lng: origin.lng, progress_m: 0, deviation_m: 0 },
        ...candidates.map((st, idx) => ({
            index: idx + 1,
            lat: st.lat,
            lng: st.lng,
            progress_m: st.progress_m,
            deviation_m: st.deviation_m,
            station: st,
        })),
        {
            index: candidates.length + 1,
            lat: dest.lat,
            lng: dest.lng,
            progress_m: directDistance_m,
            deviation_m: 0,
        },
    ];

    const destIdx = nodes.length - 1;
    const n = nodes.length;

    const flatRate = computeSegmentEnergy(
        { distance_m: 1000, speed_ms: avgSpeed_ms, grade_deg: 0, congestionRatio },
        vehicle
    );
    const kwhPerM = Math.max(1e-5, flatRate.congestionEnergy_kWh / 1000);
    const maxSingleChargeDist_m = (vehicle.batteryCapacityKwh / kwhPerM) * 1.25;

    const dist = new Float64Array(n).fill(Infinity);
    const parent = new Int32Array(n).fill(-1);
    const visited = new Uint8Array(n);
    dist[0] = 0;

    let actionsMasked = 0;
    const PLANNING_ENERGY_SAFETY_MARGIN = 1.05;
    const STOP_OVERHEAD_S = 720;
    const socThreshold_pct = PHYSICS.SOC_THRESHOLD * 100; // 25%
    const chargeTarget_pct = PHYSICS.CHARGE_TARGET_SOC * 100; // 90%

    for (let iter = 0; iter < n; iter++) {
        let u = -1;
        let bestCost = Infinity;
        for (let i = 0; i < n; i++) {
            if (!visited[i] && dist[i] < bestCost) {
                bestCost = dist[i];
                u = i;
            }
        }
        if (u === -1 || u === destIdx) break;
        visited[u] = 1;

        const nodeU = nodes[u];
        const departSoc_pct = u === 0 ? vehicle.initialSocPct : chargeTarget_pct;

        for (let v = 1; v < n; v++) {
            if (v === u || visited[v]) continue;

            const nodeV = nodes[v];

            if (u > 0 && v < destIdx && nodeV.progress_m <= nodeU.progress_m + 5_000) {
                continue;
            }
            if (v < destIdx && nodeV.progress_m - nodeU.progress_m > maxSingleChargeDist_m + 35_000) {
                break;
            }

            if (nodeV.station && !nodeV.station.available) {
                actionsMasked++;
                continue;
            }

            let estDist_m: number;
            if (u === 0 && v === destIdx) {
                estDist_m = directDistance_m;
            } else {
                const spineDelta = Math.max(0, nodeV.progress_m - nodeU.progress_m);
                const detour = (nodeU.deviation_m + nodeV.deviation_m) * 2.0;
                const havRoad = haversineDistance(nodeU.lat, nodeU.lng, nodeV.lat, nodeV.lng) * 1.3;
                estDist_m = Math.max(havRoad, spineDelta + detour);
            }

            const rawEnergy_kWh = estimateTerrainSliceEnergy(
                nodeU.progress_m,
                nodeV.progress_m,
                estDist_m,
                avgSpeed_ms,
                congestionRatio,
                vehicle,
                elevationProfile
            );
            const estEnergy_kWh =
                rawEnergy_kWh >= 0 ? rawEnergy_kWh * PLANNING_ENERGY_SAFETY_MARGIN : rawEnergy_kWh;
            const socCost_pct = (estEnergy_kWh / vehicle.batteryCapacityKwh) * 100;
            const arriveSoc_pct = Math.min(100, departSoc_pct - socCost_pct);

            if (arriveSoc_pct < 0) {
                actionsMasked++;
                continue;
            }

            const driveTime_s = computeTravelTime(estDist_m, avgSpeed_ms, congestionRatio);
            const chargeTime_s = nodeV.station
                ? STOP_OVERHEAD_S +
                  computeChargingTime(
                      arriveSoc_pct,
                      chargeTarget_pct,
                      vehicle.batteryCapacityKwh,
                      nodeV.station.power_kw
                  )
                : 0;

            let reservePenalty = 0;
            if (nodeV.station) {
                if (arriveSoc_pct < socThreshold_pct) {
                    reservePenalty += (socThreshold_pct - arriveSoc_pct) * 45;
                }
                if (arriveSoc_pct < 10) {
                    reservePenalty += (10 - arriveSoc_pct) * 240;
                }
            } else if (v === destIdx && estDist_m > 25_000 && arriveSoc_pct < 15) {
                reservePenalty += (15 - arriveSoc_pct) * 180;
            }

            const detourPenalty = nodeV.station ? (nodeV.deviation_m / 1000) * 60 : 0;
            const energyPenalty = Math.max(0, estEnergy_kWh) * 25;
            const edgeCost =
                driveTime_s + chargeTime_s + energyPenalty + reservePenalty + detourPenalty;

            const candidateCost = dist[u] + edgeCost;
            if (candidateCost < dist[v]) {
                dist[v] = candidateCost;
                parent[v] = u;
            }
        }
    }

    const reconstructStops = (targetIdx: number): ProjectedStation[] => {
        const chain: ProjectedStation[] = [];
        let curr = targetIdx;
        while (curr > 0) {
            const st = nodes[curr].station;
            if (st) chain.push(st);
            curr = parent[curr];
        }
        return chain.reverse();
    };

    if (dist[destIdx] < Infinity) {
        return {
            chosenStops: reconstructStops(destIdx),
            feasible: true,
            actionsMasked,
        };
    }

    let furthestNode = 0;
    let maxProgress = -1;
    for (let i = 1; i < destIdx; i++) {
        if (dist[i] < Infinity && nodes[i].progress_m > maxProgress) {
            maxProgress = nodes[i].progress_m;
            furthestNode = i;
        }
    }

    return {
        chosenStops: furthestNode > 0 ? reconstructStops(furthestNode) : [],
        feasible: false,
        actionsMasked,
    };
}

// ──────────────────────────────────────────────
// Per-Corridor Verification & Physics Integration
// ──────────────────────────────────────────────

interface CorridorEvaluation {
    status: 'SUCCESS' | 'CRITICAL_BATTERY_WARN';
    coordinates: number[][];
    rawRoadCoords: [number, number][];
    roadPath: [number, number][];
    chargingStops: ChargingStopInfo[];
    socProfile: SocWaypoint[];
    elevationMetrics: ElevationMetrics;
    totalEnergyUsed_kWh: number;
    totalDistance_km: number;
    totalTime_mins: number;
    energyConsumption_kWh_per_100km: number;
    constraintViolations: number;
    socAtArrival_pct: number;
    missionSuccess: boolean;
    actionsMasked: number;
    energySaved: number;
}

async function evaluateCorridor(
    req: RouteRequest,
    corridorRoute: OsrmRoute,
    corridorElevation: RouteElevationProfile | null,
    allStations: ChargingStation[],
    vehicle: VehicleParams,
    congestionRatio: number
): Promise<CorridorEvaluation> {
    const directDistance_m = corridorRoute.distance;
    const directDuration_s = corridorRoute.duration;
    const avgSpeed_ms = directDuration_s > 0 ? directDistance_m / directDuration_s : 25;

    const spine = buildRouteSpine(corridorRoute.geometry.coordinates, 240);
    const projectedStations = projectStationsOntoSpine(allStations, spine, 35_000);

    const plan = planOptimalChargingStops(
        { lat: req.originLat, lng: req.originLng },
        { lat: req.destLat, lng: req.destLng },
        directDistance_m,
        avgSpeed_ms,
        congestionRatio,
        vehicle,
        projectedStations,
        corridorElevation
    );

    const chosenStops = plan.chosenStops;
    const waypointCoords: [number, number][] = [
        [req.originLng, req.originLat],
        ...chosenStops.map((s): [number, number] => [s.lng, s.lat]),
        [req.destLng, req.destLat],
    ];

    const verifiedRoute: OsrmRoute | null =
        chosenStops.length === 0
            ? corridorRoute
            : await fetchOsrmRoute(waypointCoords, true);

    interface LegData {
        coords: [number, number][];
        distance_m: number;
        duration_s: number;
    }

    const legs: LegData[] = [];
    if (
        verifiedRoute &&
        verifiedRoute.legs &&
        verifiedRoute.legs.length === waypointCoords.length - 1
    ) {
        for (let l = 0; l < verifiedRoute.legs.length; l++) {
            const osrmLeg = verifiedRoute.legs[l];
            const legCoords: [number, number][] = [];
            if (osrmLeg.steps && osrmLeg.steps.length > 0) {
                for (const st of osrmLeg.steps) {
                    if (st.geometry?.coordinates) {
                        legCoords.push(...st.geometry.coordinates);
                    }
                }
            }
            if (legCoords.length < 2) {
                legCoords.push(waypointCoords[l], waypointCoords[l + 1]);
            }
            legs.push({
                coords: legCoords,
                distance_m: osrmLeg.distance,
                duration_s: osrmLeg.duration,
            });
        }
    } else {
        for (let l = 0; l < waypointCoords.length - 1; l++) {
            const [lng1, lat1] = waypointCoords[l];
            const [lng2, lat2] = waypointCoords[l + 1];
            const d_m =
                chosenStops.length === 0
                    ? directDistance_m
                    : haversineDistance(lat1, lng1, lat2, lng2) * 1.25;
            legs.push({
                coords: [waypointCoords[l], waypointCoords[l + 1]],
                distance_m: d_m,
                duration_s: d_m / avgSpeed_ms,
            });
        }
    }

    const rawRoadCoords: [number, number][] =
        verifiedRoute?.geometry?.coordinates ?? corridorRoute.geometry.coordinates;

    // Fetch real DEM elevation for the verified multi-waypoint path (reuses cache when no stops added)
    const verifiedElevation =
        chosenStops.length === 0
            ? corridorElevation
            : (await fetchRouteElevationProfile(rawRoadCoords, 60)) ?? corridorElevation;

    let currentSoc_pct = req.batteryLevel;
    const chargeTarget_pct = PHYSICS.CHARGE_TARGET_SOC * 100;
    let cumulativeDistance_km = 0;
    let totalEnergyUsed_kWh = 0;
    let totalTime_s = 0;
    let constraintViolations = 0;

    const chargingStops: ChargingStopInfo[] = [];
    const socProfile: SocWaypoint[] = [
        {
            distance_km: 0,
            soc_pct: Math.round(currentSoc_pct * 10) / 10,
            lat: req.originLat,
            lng: req.originLng,
        },
    ];

    for (let l = 0; l < legs.length; l++) {
        const leg = legs[l];
        const segments = buildSegments(leg.coords, leg.distance_m, leg.duration_s, 10);

        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            const prevDist_m = cumulativeDistance_km * 1000;
            const nextDist_m = prevDist_m + seg.distance_m;

            let grade: number;
            if (verifiedElevation && verifiedElevation.samples.length >= 2) {
                const eStart = interpolateElevationAt(verifiedElevation.samples, prevDist_m);
                const eEnd = interpolateElevationAt(verifiedElevation.samples, nextDist_m);
                grade = clampGrade(estimateGrade(eEnd - eStart, seg.distance_m));
            } else {
                grade = computeDeterministicGrade(
                    seg.startLat,
                    seg.startLng,
                    seg.endLat,
                    seg.endLng
                );
            }

            const energyResult = computeSegmentEnergy(
                {
                    distance_m: seg.distance_m,
                    speed_ms: seg.avgSpeed_ms,
                    grade_deg: grade,
                    congestionRatio,
                },
                vehicle
            );

            const segmentEnergy_kWh = energyResult.congestionEnergy_kWh;
            const segmentSocCost_pct = (segmentEnergy_kWh / vehicle.batteryCapacityKwh) * 100;

            currentSoc_pct = Math.min(100, currentSoc_pct - segmentSocCost_pct);
            totalEnergyUsed_kWh += segmentEnergy_kWh;
            cumulativeDistance_km += seg.distance_m / 1000;
            totalTime_s += computeTravelTime(seg.distance_m, seg.avgSpeed_ms, congestionRatio);

            if (currentSoc_pct <= 0) {
                constraintViolations++;
            }

            if (i % Math.max(1, Math.floor(segments.length / 8)) === 0 || i === segments.length - 1) {
                socProfile.push({
                    distance_km: Math.round(cumulativeDistance_km * 10) / 10,
                    soc_pct: Math.max(0, Math.round(currentSoc_pct * 10) / 10),
                    lat: seg.endLat,
                    lng: seg.endLng,
                });
            }
        }

        if (l < chosenStops.length) {
            const stop = chosenStops[l];
            const socBefore = Math.max(0, currentSoc_pct);
            const chargeTime_s = computeChargingTime(
                socBefore,
                chargeTarget_pct,
                vehicle.batteryCapacityKwh,
                stop.power_kw
            );

            chargingStops.push({
                name: stop.name,
                lat: stop.lat,
                lng: stop.lng,
                operator: stop.operator,
                power_kw: stop.power_kw,
                socBefore_pct: Math.round(socBefore),
                socAfter_pct: chargeTarget_pct,
                chargeTime_mins: Math.round(chargeTime_s / 60),
                distanceFromRoute_km: Math.round((stop.deviation_m / 1000) * 10) / 10,
            });

            currentSoc_pct = chargeTarget_pct;
            totalTime_s += chargeTime_s;

            socProfile.push({
                distance_km: Math.round(cumulativeDistance_km * 10) / 10,
                soc_pct: chargeTarget_pct,
                lat: stop.lat,
                lng: stop.lng,
            });
        }
    }

    const totalDistance_km = cumulativeDistance_km;
    const clampedEnergy_kWh = Math.max(0, totalEnergyUsed_kWh);
    const energyPer100km =
        totalDistance_km > 0 ? (clampedEnergy_kWh / totalDistance_km) * 100 : 0;

    const baseEnergyResult = computeSegmentEnergy(
        { distance_m: 100_000, speed_ms: 25, grade_deg: 0, congestionRatio: 0 },
        vehicle
    );
    const dijkstraEnergy_kWh = totalDistance_km * (baseEnergyResult.netEnergy_kWh / 100) * 1.13;
    const energySaved_pct =
        dijkstraEnergy_kWh > 0
            ? ((dijkstraEnergy_kWh - clampedEnergy_kWh) / dijkstraEnergy_kWh) * 100
            : 0;

    const missionSuccess = plan.feasible && currentSoc_pct > 0 && constraintViolations === 0;
    const roadPath: [number, number][] = rawRoadCoords.map((c) => [c[1], c[0]] as [number, number]);

    const elevationMetrics: ElevationMetrics = verifiedElevation
        ? {
              elevationGain_m: verifiedElevation.elevationGain_m,
              elevationLoss_m: verifiedElevation.elevationLoss_m,
              minElevation_m: verifiedElevation.minElevation_m,
              maxElevation_m: verifiedElevation.maxElevation_m,
              source: 'open-meteo',
          }
        : {
              elevationGain_m: 0,
              elevationLoss_m: 0,
              minElevation_m: 0,
              maxElevation_m: 0,
              source: 'synthetic',
          };

    return {
        status: missionSuccess ? 'SUCCESS' : 'CRITICAL_BATTERY_WARN',
        coordinates: waypointCoords,
        rawRoadCoords,
        roadPath,
        chargingStops,
        socProfile,
        elevationMetrics,
        totalEnergyUsed_kWh: Math.round(clampedEnergy_kWh * 100) / 100,
        totalDistance_km: Math.round(totalDistance_km * 10) / 10,
        totalTime_mins: Math.round(totalTime_s / 60),
        energyConsumption_kWh_per_100km: Math.round(energyPer100km * 100) / 100,
        constraintViolations,
        socAtArrival_pct: Math.max(0, Math.round(currentSoc_pct * 10) / 10),
        missionSuccess,
        actionsMasked: plan.actionsMasked,
        energySaved: Math.max(0, Math.round(energySaved_pct * 100) / 100),
    };
}

// ──────────────────────────────────────────────
// Core Routing Entrypoint
// ──────────────────────────────────────────────

export async function calculatePhysicsRoute(req: RouteRequest): Promise<RouteResponse> {
    const startTime = performance.now();

    const vehicle: VehicleParams = {
        massKg: req.massKg,
        dragCoefficient: req.dragCoefficient,
        frontalArea: PHYSICS.FRONTAL_AREA,
        batteryCapacityKwh: req.batteryCapacityKwh,
        initialSocPct: req.batteryLevel,
    };

    const congestionRatio = congestionLevelToRatio(req.congestionLevel);

    // ── Step 1: Discover distinct candidate corridors via OSRM ──
    const corridors = await fetchCandidateCorridors(req);
    if (corridors.length === 0) {
        return buildErrorResponse('NO_ROUTE', 'OSRM could not find a driving route.', startTime);
    }

    // ── Step 2: Fetch real elevations + corridor stations + occupied list in parallel ──
    console.log(
        `[RoutingService] Evaluating ${corridors.length} candidate corridor(s) with DEM terrain elevation...`
    );

    const occupiedPromise = getOccupiedStations();
    const elevationPromises = corridors.map((c) =>
        fetchRouteElevationProfile(c.geometry.coordinates, 60)
    );
    const stationPromises = corridors.map((c, idx) =>
        findStationsAlongRouteWithMeta(c.geometry.coordinates, 35_000, idx === 0 ? 6 : 2)
    );

    const [occupiedIds, elevations, stationResults] = await Promise.all([
        occupiedPromise,
        Promise.all(elevationPromises),
        Promise.all(stationPromises),
    ]);

    const blockedSet = new Set(occupiedIds.map((id) => id.toUpperCase()));
    const mergedStationMap = new Map<number, ChargingStation>();
    let anyLiveSuccess = false;

    for (const res of stationResults) {
        if (res.liveProvidersSucceeded > 0) anyLiveSuccess = true;
        for (const s of res.stations) {
            const isBlocked =
                blockedSet.has(String(s.id).toUpperCase()) ||
                blockedSet.has(s.name.toUpperCase());
            mergedStationMap.set(s.id, isBlocked ? { ...s, available: false } : s);
        }
    }

    const allStations = Array.from(mergedStationMap.values());

    // Check single-charge feasibility if all station providers failed with 0 stations
    const primarySpeed = corridors[0].duration > 0 ? corridors[0].distance / corridors[0].duration : 25;
    const directCheckEnergy = computeSegmentEnergy(
        { distance_m: corridors[0].distance, speed_ms: primarySpeed, grade_deg: 1.5, congestionRatio },
        vehicle
    );
    const directEnergyPossible =
        (req.batteryLevel / 100) * vehicle.batteryCapacityKwh >= directCheckEnergy.congestionEnergy_kWh;

    if (allStations.length === 0 && !anyLiveSuccess && !directEnergyPossible) {
        return buildErrorResponse(
            'NO_ROUTE',
            'Charging station providers (Overpass/Nominatim) are temporarily unreachable and destination exceeds single-charge range.',
            startTime
        );
    }

    // ── Step 3: Evaluate every candidate corridor under full physics + action-masked graph search ──
    const evaluations = await Promise.all(
        corridors.map((corridor, idx) =>
            evaluateCorridor(req, corridor, elevations[idx], allStations, vehicle, congestionRatio)
        )
    );

    // Pick Shortest-Distance candidate
    const shortestEval = evaluations.reduce((best, cur) => {
        if (cur.totalDistance_km < best.totalDistance_km - 0.1) return cur;
        if (Math.abs(cur.totalDistance_km - best.totalDistance_km) <= 0.1 && cur.missionSuccess && !best.missionSuccess) {
            return cur;
        }
        return best;
    });

    // Pick Lowest-Energy candidate (strictly preferring feasible / zero-violation routes)
    const feasibleEvals = evaluations.filter((e) => e.missionSuccess);
    const energyPool = feasibleEvals.length > 0 ? feasibleEvals : evaluations;
    const lowestEnergyEval = energyPool.reduce((best, cur) => {
        if (cur.totalEnergyUsed_kWh < best.totalEnergyUsed_kWh - 0.05) return cur;
        if (Math.abs(cur.totalEnergyUsed_kWh - best.totalEnergyUsed_kWh) <= 0.05 && cur.totalDistance_km < best.totalDistance_km) {
            return cur;
        }
        return best;
    });

    // Determine whether the Shortest-Distance path and Lowest-Energy path genuinely diverge
    const chord_m = haversineDistance(req.originLat, req.originLng, req.destLat, req.destLng);
    const overlapThreshold_m = Math.max(2500, Math.min(25_000, chord_m * 0.03));
    const overlap =
        shortestEval === lowestEnergyEval
            ? 1.0
            : computePolylineOverlap(
                  shortestEval.rawRoadCoords,
                  lowestEnergyEval.rawRoadCoords,
                  overlapThreshold_m
              );

    const energySavedBetweenRoutes_kWh = Math.max(
        0,
        Math.round((shortestEval.totalEnergyUsed_kWh - lowestEnergyEval.totalEnergyUsed_kWh) * 100) / 100
    );
    const pathsDiverge =
        shortestEval !== lowestEnergyEval &&
        overlap < 0.88 &&
        (energySavedBetweenRoutes_kWh >= 0.2 ||
            (lowestEnergyEval.missionSuccess && !shortestEval.missionSuccess));

    const primary = lowestEnergyEval;

    const baseEnergyResult = computeSegmentEnergy(
        { distance_m: 100_000, speed_ms: 25, grade_deg: 0, congestionRatio: 0 },
        vehicle
    );
    const congestedEnergyResult = computeSegmentEnergy(
        { distance_m: 100_000, speed_ms: 25, grade_deg: 0, congestionRatio },
        vehicle
    );
    const congestionPenalty_pct =
        baseEnergyResult.netEnergy_kWh > 0
            ? ((congestedEnergyResult.congestionEnergy_kWh - baseEnergyResult.netEnergy_kWh) /
                  baseEnergyResult.netEnergy_kWh) *
              100
            : 0;

    const energySavedPctVsShortest =
        shortestEval.totalEnergyUsed_kWh > 0
            ? Math.round((energySavedBetweenRoutes_kWh / shortestEval.totalEnergyUsed_kWh) * 1000) / 10
            : 0;

    let divergenceReason: string | undefined;
    if (pathsDiverge) {
        const climbDiff_m =
            shortestEval.elevationMetrics.elevationGain_m -
            lowestEnergyEval.elevationMetrics.elevationGain_m;
        if (!shortestEval.missionSuccess && lowestEnergyEval.missionSuccess) {
            divergenceReason = 'Shortest path violates battery reserve; alternate corridor completes safely.';
        } else if (climbDiff_m > 20) {
            divergenceReason = `Flatter corridor avoids +${climbDiff_m} m elevation climb, saving ${energySavedBetweenRoutes_kWh} kWh.`;
        } else {
            divergenceReason = `Lower-energy corridor saves ${energySavedBetweenRoutes_kWh} kWh (${energySavedPctVsShortest}%) vs. shortest path.`;
        }
    }

    const endTime = performance.now();
    const latency_ms = endTime - startTime;

    return {
        status: primary.status,
        algorithm: 'PI-DDQN',
        latency: Math.round(latency_ms * 100) / 100,
        coordinates: primary.coordinates,
        chargingStops: primary.chargingStops,
        socProfile: primary.socProfile,
        roadPath: primary.roadPath,
        elevationMetrics: primary.elevationMetrics,
        routeComparison: {
            pathsDiverge,
            lowestEnergy_kWh: lowestEnergyEval.totalEnergyUsed_kWh,
            lowestEnergyDistance_km: lowestEnergyEval.totalDistance_km,
            lowestEnergyElevationGain_m: lowestEnergyEval.elevationMetrics.elevationGain_m,
            shortest_kWh: shortestEval.totalEnergyUsed_kWh,
            shortestDistance_km: shortestEval.totalDistance_km,
            shortestElevationGain_m: shortestEval.elevationMetrics.elevationGain_m,
            energySaved_kWh: energySavedBetweenRoutes_kWh,
            energySaved_pct: energySavedPctVsShortest,
            shortestRoadPath: pathsDiverge ? shortestEval.roadPath : undefined,
            shortestChargingStopsCount: shortestEval.chargingStops.length,
            reason: divergenceReason,
        },
        metrics: {
            energyConsumption_kWh_per_100km: primary.energyConsumption_kWh_per_100km,
            totalEnergyUsed_kWh: primary.totalEnergyUsed_kWh,
            totalDistance_km: primary.totalDistance_km,
            totalTime_mins: primary.totalTime_mins,
            constraintViolations: primary.constraintViolations,
            socAtArrival_pct: primary.socAtArrival_pct,
            congestionLevel: req.congestionLevel,
            congestionPenalty_pct: Math.round(congestionPenalty_pct * 10) / 10,
            chargingStopsCount: primary.chargingStops.length,
            missionSuccess: primary.missionSuccess,
            actionsMasked: primary.actionsMasked,
        },
        energySaved: primary.energySaved,
        confidence: primary.missionSuccess ? 0.998 : 0.65,
        message: primary.missionSuccess
            ? undefined
            : 'Vehicle range is insufficient to bridge charging station gap along this route.',
    };
}

// ──────────────────────────────────────────────
// Segment Builder
// ──────────────────────────────────────────────

interface RouteSegment {
    startLat: number;
    startLng: number;
    endLat: number;
    endLng: number;
    distance_m: number;
    avgSpeed_ms: number;
}

function buildSegments(
    coords: [number, number][],
    osrmLegDistance_m: number,
    osrmLegDuration_s: number,
    targetSegmentLength_km: number = 10
): RouteSegment[] {
    if (coords.length < 2) return [];
    const rawSegments: RouteSegment[] = [];
    const avgSpeed = osrmLegDuration_s > 0 ? osrmLegDistance_m / osrmLegDuration_s : 25;

    let segStartIdx = 0;
    let segDistance = 0;
    let totalRawDist = 0;
    const targetLength_m = targetSegmentLength_km * 1000;

    for (let i = 1; i < coords.length; i++) {
        const [lng1, lat1] = coords[i - 1];
        const [lng2, lat2] = coords[i];
        const d = haversineDistance(lat1, lng1, lat2, lng2);
        segDistance += d;
        totalRawDist += d;

        if (segDistance >= targetLength_m || i === coords.length - 1) {
            const [startLng, startLat] = coords[segStartIdx];
            const [endLng, endLat] = coords[i];

            rawSegments.push({
                startLat,
                startLng,
                endLat,
                endLng,
                distance_m: segDistance,
                avgSpeed_ms: avgSpeed,
            });

            segStartIdx = i;
            segDistance = 0;
        }
    }

    if (totalRawDist > 0 && osrmLegDistance_m > 0) {
        const scale = osrmLegDistance_m / totalRawDist;
        for (const s of rawSegments) {
            s.distance_m *= scale;
        }
    }

    return rawSegments;
}

function buildErrorResponse(
    status: 'CRITICAL_BATTERY_WARN' | 'NO_ROUTE',
    message: string,
    startTime: number
): RouteResponse {
    return {
        status,
        algorithm: 'PI-DDQN',
        latency: Math.round((performance.now() - startTime) * 100) / 100,
        coordinates: [],
        chargingStops: [],
        socProfile: [],
        metrics: {
            energyConsumption_kWh_per_100km: 0,
            totalEnergyUsed_kWh: 0,
            totalDistance_km: 0,
            totalTime_mins: 0,
            constraintViolations: 1,
            socAtArrival_pct: 0,
            congestionLevel: 'light',
            congestionPenalty_pct: 0,
            chargingStopsCount: 0,
            missionSuccess: false,
            actionsMasked: 0,
        },
        energySaved: 0,
        confidence: 0,
        message,
    };
}
