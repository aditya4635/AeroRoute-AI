/**
 * ElevationService.ts
 *
 * Batch DEM terrain elevation lookup backed by Open-Meteo Elevation API,
 * with quantized spatial LRU/TTL caching, single-flight coalescing, bounded
 * timeouts, and graceful degradation when offline.
 */

import { haversineDistance } from './PhysicsEngine';

export interface ElevationSample {
    cumDist_m: number;
    elevation_m: number;
}

export interface RouteElevationProfile {
    samples: ElevationSample[];
    elevationGain_m: number;
    elevationLoss_m: number;
    minElevation_m: number;
    maxElevation_m: number;
    source: 'open-meteo' | 'synthetic';
}

const ELEVATION_ENDPOINT = 'https://api.open-meteo.com/v1/elevation';
const USER_AGENT = 'AeroRoute-AI/1.0 (+https://github.com/aditya4635/AeroRoute-AI)';
const REQUEST_TIMEOUT_MS = 5000;
const MAX_BATCH_POINTS = 80;
const CACHE_MAX_ENTRIES = 5000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h static terrain cache
const CIRCUIT_COOLDOWN_MS = 60 * 1000;

interface CachedElevation {
    elevation_m: number;
    expiresAt: number;
}

const pointCache = new Map<string, CachedElevation>();
let inFlightLookup: Promise<void> | null = null;
let circuitOpenUntil = 0;

function quantizeCoord(lat: number, lng: number): { key: string; qLat: number; qLng: number } {
    const qLat = Math.round(lat * 100) / 100; // ~1.1 km grid
    const qLng = Math.round(lng * 100) / 100;
    return { key: `${qLat},${qLng}`, qLat, qLng };
}

function getCachedElevation(key: string): number | null {
    const entry = pointCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        pointCache.delete(key);
        return null;
    }
    pointCache.delete(key);
    pointCache.set(key, entry);
    return entry.elevation_m;
}

function setCachedElevation(key: string, elevation_m: number): void {
    if (pointCache.has(key)) pointCache.delete(key);
    while (pointCache.size >= CACHE_MAX_ENTRIES) {
        const oldestKey = pointCache.keys().next().value;
        if (oldestKey === undefined) break;
        pointCache.delete(oldestKey);
    }
    pointCache.set(key, {
        elevation_m,
        expiresAt: Date.now() + CACHE_TTL_MS,
    });
}

/**
 * Fetch elevation (meters) for an array of [lng, lat] points using cache + batched GET.
 * Returns null if upstream is unreachable so callers can degrade gracefully.
 */
async function fetchElevationsBatch(points: [number, number][]): Promise<number[] | null> {
    if (points.length === 0) return [];

    // Wait for any active batch first to maximize cache hits across concurrent corridors
    if (inFlightLookup) {
        await inFlightLookup.catch(() => undefined);
    }

    const keys: string[] = [];
    const missingMap = new Map<string, { qLat: number; qLng: number }>();

    for (const [lng, lat] of points) {
        const { key, qLat, qLng } = quantizeCoord(lat, lng);
        keys.push(key);
        if (getCachedElevation(key) === null && !missingMap.has(key)) {
            missingMap.set(key, { qLat, qLng });
        }
    }

    if (missingMap.size > 0) {
        if (Date.now() < circuitOpenUntil) {
            return null;
        }

        const missingEntries = Array.from(missingMap.entries());
        const fetchTask = (async () => {
            for (let i = 0; i < missingEntries.length; i += MAX_BATCH_POINTS) {
                const chunk = missingEntries.slice(i, i + MAX_BATCH_POINTS);
                const lats = chunk.map(([, c]) => c.qLat).join(',');
                const lngs = chunk.map(([, c]) => c.qLng).join(',');
                const url = `${ELEVATION_ENDPOINT}?latitude=${lats}&longitude=${lngs}`;

                const response = await fetch(url, {
                    headers: {
                        'User-Agent': USER_AGENT,
                        'Accept': 'application/json',
                    },
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                });

                if (!response.ok) {
                    throw new Error(`Elevation API HTTP ${response.status}`);
                }

                const data = (await response.json()) as { elevation?: number[] };
                if (!Array.isArray(data.elevation) || data.elevation.length !== chunk.length) {
                    throw new Error('Malformed elevation response payload');
                }

                for (let j = 0; j < chunk.length; j++) {
                    const val = Number(data.elevation[j]);
                    setCachedElevation(chunk[j][0], Number.isFinite(val) ? val : 0);
                }
            }
        })();

        inFlightLookup = fetchTask;
        try {
            await fetchTask;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[ElevationService] Lookup failed, opening circuit: ${msg}`);
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            return null;
        } finally {
            inFlightLookup = null;
        }
    }

    const result: number[] = [];
    for (const key of keys) {
        const cached = getCachedElevation(key);
        if (cached === null) return null;
        result.push(cached);
    }
    return result;
}

/**
 * Sample elevation along a route polyline ([lng, lat][]) up to ~60 anchor points.
 */
export async function fetchRouteElevationProfile(
    coords: [number, number][],
    maxAnchors: number = 60
): Promise<RouteElevationProfile | null> {
    if (coords.length < 2) return null;

    const cumDists: number[] = [0];
    for (let i = 1; i < coords.length; i++) {
        cumDists.push(
            cumDists[i - 1] + haversineDistance(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0])
        );
    }

    const anchorIndices: number[] = [];
    if (coords.length <= maxAnchors) {
        for (let i = 0; i < coords.length; i++) anchorIndices.push(i);
    } else {
        const step = (coords.length - 1) / (maxAnchors - 1);
        for (let i = 0; i < maxAnchors; i++) {
            anchorIndices.push(Math.round(i * step));
        }
    }

    const anchorPoints = anchorIndices.map((idx) => coords[idx]);
    const elevations = await fetchElevationsBatch(anchorPoints);
    if (!elevations) return null;

    const samples: ElevationSample[] = [];
    let elevationGain_m = 0;
    let elevationLoss_m = 0;
    let minElevation_m = Infinity;
    let maxElevation_m = -Infinity;

    for (let i = 0; i < anchorIndices.length; i++) {
        const ele = elevations[i];
        samples.push({
            cumDist_m: cumDists[anchorIndices[i]],
            elevation_m: ele,
        });
        if (ele < minElevation_m) minElevation_m = ele;
        if (ele > maxElevation_m) maxElevation_m = ele;
        if (i > 0) {
            const diff = ele - elevations[i - 1];
            if (diff > 0) elevationGain_m += diff;
            else elevationLoss_m += Math.abs(diff);
        }
    }

    return {
        samples,
        elevationGain_m: Math.round(elevationGain_m),
        elevationLoss_m: Math.round(elevationLoss_m),
        minElevation_m: Math.round(minElevation_m),
        maxElevation_m: Math.round(maxElevation_m),
        source: 'open-meteo',
    };
}

/**
 * Piecewise-linear interpolation of elevation at cumulative route distance d_m.
 */
export function interpolateElevationAt(samples: ElevationSample[], dist_m: number): number {
    if (samples.length === 0) return 0;
    if (dist_m <= samples[0].cumDist_m) return samples[0].elevation_m;
    const last = samples[samples.length - 1];
    if (dist_m >= last.cumDist_m) return last.elevation_m;

    // Binary search for bracketing interval
    let lo = 0;
    let hi = samples.length - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].cumDist_m <= dist_m) lo = mid;
        else hi = mid;
    }

    const s0 = samples[lo];
    const s1 = samples[hi];
    const span = s1.cumDist_m - s0.cumDist_m;
    if (span <= 0) return s0.elevation_m;
    const t = (dist_m - s0.cumDist_m) / span;
    return s0.elevation_m + t * (s1.elevation_m - s0.elevation_m);
}
