/**
 * ChargingStationService.ts
 *
 * Resilient multi-tier EV charging station discovery service:
 *   1. Bounded LRU + TTL spatial tile cache with in-flight coalescing
 *   2. Overpass API pool (explicit User-Agent, JSON validation, circuit breaker)
 *   3. Optional OpenChargeMap integration (when OPENCHARGEMAP_API_KEY is set)
 *   4. Rate-limited Nominatim OSM fallback ([charging_station] special query)
 *   5. Verified highway corridor fallback catalog for sparse OSM corridors / outages
 */

import { haversineDistance } from './PhysicsEngine';
import { queryFallbackStationsInBBox } from '../data/corridorFallbackStations';

export interface ChargingStation {
    id: number;
    name: string;
    lat: number;
    lng: number;
    operator: string;
    power_kw: number;
    sockets: number;
    available: boolean;
    source?: 'overpass' | 'nominatim' | 'openchargemap' | 'corridor_fallback';
}

export interface StationSearchResult {
    stations: ChargingStation[];
    liveProvidersSucceeded: number;
    liveProvidersFailed: number;
    usedFallbackCatalog: boolean;
}

interface OverpassElement {
    type: 'node' | 'way' | 'relation';
    id: number;
    lat?: number;
    lon?: number;
    center?: { lat: number; lon: number };
    tags?: Record<string, string>;
}

interface NominatimItem {
    osm_id: number;
    lat: string;
    lon: string;
    name?: string;
    display_name?: string;
    extratags?: Record<string, string>;
}

interface SpatialBBox {
    key: string;
    south: number;
    west: number;
    north: number;
    east: number;
}

const USER_AGENT = 'AeroRoute-AI/1.0 (+https://github.com/aditya4635/AeroRoute-AI)';
const OVERPASS_TIMEOUT_MS = 4500;
const REQUEST_TIMEOUT_MS = 7000;
const TILE_SIZE_DEG = 0.8;
const TILE_CACHE_MAX_ENTRIES = 400;
const TILE_CACHE_TTL_MS = 30 * 60 * 1000;
const CIRCUIT_OPEN_MS = 60 * 1000;
const NOMINATIM_MIN_INTERVAL_MS = 1100;
const MAX_LIVE_FALLBACK_TILES = 6;

// ──────────────────────────────────────────────
// Spatial LRU + TTL Cache with In-Flight Coalescing
// ──────────────────────────────────────────────

interface CacheEntry {
    stations: ChargingStation[];
    fromLiveProvider: boolean;
    expiresAt: number;
}

const tileCache = new Map<string, CacheEntry>();
const inFlightTiles = new Map<string, Promise<CacheEntry>>();

function getCachedTile(key: string): CacheEntry | null {
    const entry = tileCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        tileCache.delete(key);
        return null;
    }
    // Refresh LRU order
    tileCache.delete(key);
    tileCache.set(key, entry);
    return entry;
}

function setCachedTile(key: string, entry: CacheEntry): void {
    if (tileCache.has(key)) tileCache.delete(key);
    while (tileCache.size >= TILE_CACHE_MAX_ENTRIES) {
        const oldestKey = tileCache.keys().next().value;
        if (oldestKey === undefined) break;
        tileCache.delete(oldestKey);
    }
    tileCache.set(key, entry);
}

// ──────────────────────────────────────────────
// Overpass Pool with Per-Endpoint Circuit Breaker
// ──────────────────────────────────────────────

const OVERPASS_ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

interface EndpointCircuit {
    failures: number;
    openUntil: number;
}

const endpointCircuits = new Map<string, EndpointCircuit>(
    OVERPASS_ENDPOINTS.map((url) => [url, { failures: 0, openUntil: 0 }])
);

function isEndpointHealthy(url: string): boolean {
    const state = endpointCircuits.get(url);
    return !state || Date.now() >= state.openUntil;
}

function recordEndpointSuccess(url: string): void {
    endpointCircuits.set(url, { failures: 0, openUntil: 0 });
}

function recordEndpointFailure(url: string): void {
    const prev = endpointCircuits.get(url) || { failures: 0, openUntil: 0 };
    const failures = prev.failures + 1;
    // Open circuit immediately on failure to avoid stalling multi-tile routes
    const openUntil = Date.now() + CIRCUIT_OPEN_MS;
    endpointCircuits.set(url, { failures, openUntil });
}

function parsePowerKw(tags?: Record<string, string>): number {
    if (!tags) return 50;
    const candidates = [
        tags['socket:ccs2:output'],
        tags['socket:chademo:output'],
        tags['socket:type2_combo:output'],
        tags['socket:type2:output'],
        tags['charging_station:output'],
        tags['maxpower'],
    ];
    for (const raw of candidates) {
        if (!raw) continue;
        const parsed = parseFloat(raw);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 50;
}

function parseSockets(tags?: Record<string, string>): number {
    if (!tags) return 2;
    const raw = tags['capacity'] || tags['sockets'];
    if (raw) {
        const parsed = parseInt(raw, 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 2;
}

function parseOverpassElement(el: OverpassElement): ChargingStation | null {
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return null;
    }
    const tags = el.tags || {};
    return {
        id: el.id,
        name: tags['name'] || tags['operator'] || `Charging Station #${el.id}`,
        lat,
        lng,
        operator: tags['operator'] || 'Public EV Network',
        power_kw: parsePowerKw(tags),
        sockets: parseSockets(tags),
        available: true,
        source: 'overpass',
    };
}

let overpassRoundRobinIdx = 0;

async function queryOverpassBBox(box: SpatialBBox): Promise<ChargingStation[] | null> {
    const healthyEndpoints = OVERPASS_ENDPOINTS.filter(isEndpointHealthy);
    if (healthyEndpoints.length === 0) return null;

    const query = `[out:json][timeout:10];nwr["amenity"="charging_station"](${box.south},${box.west},${box.north},${box.east});out center;`;

    // Round-robin pick 1 healthy endpoint per tile so parallel tiles probe mirrors concurrently
    // instead of stalling sequentially across multiple timeouts.
    const endpoint = healthyEndpoints[overpassRoundRobinIdx % healthyEndpoints.length];
    overpassRoundRobinIdx++;

    try {
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                'User-Agent': USER_AGENT,
            },
            body: `data=${encodeURIComponent(query)}`,
            signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
        });

        if (!response.ok) {
            console.warn(`[ChargingStationService] Overpass (${endpoint}) returned ${response.status}`);
            recordEndpointFailure(endpoint);
            return null;
        }

        const text = await response.text();
        // Reject HTML/XML error pages served with HTTP 200
        if (text.trimStart().startsWith('<')) {
            console.warn(`[ChargingStationService] Overpass (${endpoint}) returned HTML instead of JSON`);
            recordEndpointFailure(endpoint);
            return null;
        }

        const data = JSON.parse(text);
        if (!Array.isArray(data?.elements)) {
            recordEndpointFailure(endpoint);
            return null;
        }

        recordEndpointSuccess(endpoint);
        const stations: ChargingStation[] = [];
        for (const el of data.elements as OverpassElement[]) {
            const parsed = parseOverpassElement(el);
            if (parsed) stations.push(parsed);
        }
        return stations;
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[ChargingStationService] Overpass (${endpoint}) failed: ${msg}`);
        recordEndpointFailure(endpoint);
        return null;
    }
}

// ──────────────────────────────────────────────
// Rate-Limited Nominatim & Optional OpenChargeMap
// ──────────────────────────────────────────────

let nominatimQueue: Promise<unknown> = Promise.resolve();
let lastNominatimCallAt = 0;

function enqueueNominatim<T>(fn: () => Promise<T>): Promise<T> {
    const run = nominatimQueue.then(async () => {
        const waitMs = Math.max(0, lastNominatimCallAt + NOMINATIM_MIN_INTERVAL_MS - Date.now());
        if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        lastNominatimCallAt = Date.now();
        return fn();
    });
    nominatimQueue = run.catch(() => undefined);
    return run;
}

async function queryNominatimBBox(box: SpatialBBox): Promise<ChargingStation[] | null> {
    return enqueueNominatim(async () => {
        try {
            const viewbox = `${box.west},${box.north},${box.east},${box.south}`;
            const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent('[charging_station]')}&format=jsonv2&extratags=1&viewbox=${viewbox}&bounded=1&limit=50`;
            const response = await fetch(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Accept': 'application/json',
                },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });

            if (!response.ok) {
                console.warn(`[ChargingStationService] Nominatim returned ${response.status}`);
                return null;
            }

            const items = (await response.json()) as NominatimItem[];
            if (!Array.isArray(items)) return null;

            return items
                .map((item): ChargingStation | null => {
                    const lat = parseFloat(item.lat);
                    const lng = parseFloat(item.lon);
                    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
                    const tags = item.extratags || {};
                    return {
                        id: item.osm_id,
                        name: item.name || tags['operator'] || `Charging Station #${item.osm_id}`,
                        lat,
                        lng,
                        operator: tags['operator'] || 'OpenStreetMap EV',
                        power_kw: parsePowerKw(tags),
                        sockets: parseSockets(tags),
                        available: true,
                        source: 'nominatim',
                    };
                })
                .filter((s): s is ChargingStation => s !== null);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[ChargingStationService] Nominatim fallback failed: ${msg}`);
            return null;
        }
    });
}

async function queryOpenChargeMapBBox(box: SpatialBBox): Promise<ChargingStation[] | null> {
    const apiKey = process.env.OPENCHARGEMAP_API_KEY;
    if (!apiKey) return null;

    try {
        const centerLat = (box.south + box.north) / 2;
        const centerLng = (box.west + box.east) / 2;
        const radiusKm = Math.ceil(haversineDistance(box.south, box.west, box.north, box.east) / 2000);
        const url = `https://api.openchargemap.io/v3/poi/?output=json&latitude=${centerLat}&longitude=${centerLng}&distance=${Math.min(100, radiusKm)}&distanceunit=KM&maxresults=100`;

        const response = await fetch(url, {
            headers: {
                'X-API-Key': apiKey,
                'User-Agent': USER_AGENT,
                'Accept': 'application/json',
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) return null;
        const pois = (await response.json()) as Array<{
            ID: number;
            AddressInfo?: { Title?: string; Latitude?: number; Longitude?: number };
            OperatorInfo?: { Title?: string };
            Connections?: Array<{ PowerKW?: number; Quantity?: number }>;
            StatusType?: { IsOperational?: boolean };
        }>;
        if (!Array.isArray(pois)) return null;

        const out: ChargingStation[] = [];
        for (const poi of pois) {
            const lat = poi.AddressInfo?.Latitude;
            const lng = poi.AddressInfo?.Longitude;
            if (lat === undefined || lng === undefined) continue;
            const maxPower = (poi.Connections || []).reduce(
                (best, c) => Math.max(best, c.PowerKW || 0),
                0
            );
            const sockets = (poi.Connections || []).reduce(
                (sum, c) => sum + (c.Quantity || 1),
                0
            );
            out.push({
                id: poi.ID + 1_000_000_000,
                name: poi.AddressInfo?.Title || `OCM Station #${poi.ID}`,
                lat,
                lng,
                operator: poi.OperatorInfo?.Title || 'OpenChargeMap',
                power_kw: maxPower > 0 ? maxPower : 50,
                sockets: sockets > 0 ? sockets : 2,
                available: poi.StatusType?.IsOperational ?? true,
                source: 'openchargemap',
            });
        }
        return out;
    } catch {
        return null;
    }
}

// ──────────────────────────────────────────────
// Spatial Grid Partitioning & Deduplication
// ──────────────────────────────────────────────

function buildCorridorGridTiles(
    routeCoords: [number, number][],
    corridorRadius_m: number
): SpatialBBox[] {
    const padDeg = Math.max(0.25, corridorRadius_m / 111_000);
    const tileMap = new Map<string, SpatialBBox>();

    // Subsample polyline at ~15km resolution so we never miss a grid tile while staying O(N)
    const step = Math.max(1, Math.floor(routeCoords.length / 180));
    const sampleIndices: number[] = [];
    for (let i = 0; i < routeCoords.length; i += step) {
        sampleIndices.push(i);
    }
    if (sampleIndices[sampleIndices.length - 1] !== routeCoords.length - 1) {
        sampleIndices.push(routeCoords.length - 1);
    }

    for (const idx of sampleIndices) {
        const [lng, lat] = routeCoords[idx];
        const minLat = Math.floor((lat - padDeg) / TILE_SIZE_DEG) * TILE_SIZE_DEG;
        const maxLat = Math.floor((lat + padDeg) / TILE_SIZE_DEG) * TILE_SIZE_DEG;
        const minLng = Math.floor((lng - padDeg) / TILE_SIZE_DEG) * TILE_SIZE_DEG;
        const maxLng = Math.floor((lng + padDeg) / TILE_SIZE_DEG) * TILE_SIZE_DEG;

        for (let bLat = minLat; bLat <= maxLat + 1e-6; bLat += TILE_SIZE_DEG) {
            for (let bLng = minLng; bLng <= maxLng + 1e-6; bLng += TILE_SIZE_DEG) {
                const south = Math.round(bLat * 100) / 100;
                const west = Math.round(bLng * 100) / 100;
                const north = Math.round((bLat + TILE_SIZE_DEG) * 100) / 100;
                const east = Math.round((bLng + TILE_SIZE_DEG) * 100) / 100;
                const key = `${south},${west},${north},${east}`;
                if (!tileMap.has(key)) {
                    tileMap.set(key, { key, south, west, north, east });
                }
            }
        }
    }

    return Array.from(tileMap.values());
}

/**
 * Fetch a single spatial tile with LRU cache + single-flight deduplication.
 */
async function fetchTileStations(
    box: SpatialBBox,
    allowNominatimFallback: boolean
): Promise<CacheEntry> {
    const cached = getCachedTile(box.key);
    if (cached) return cached;

    const existingFlight = inFlightTiles.get(box.key);
    if (existingFlight) return existingFlight;

    const promise = (async (): Promise<CacheEntry> => {
        let stations = await queryOpenChargeMapBBox(box);
        if (stations === null) {
            stations = await queryOverpassBBox(box);
        }
        if (stations === null && allowNominatimFallback) {
            stations = await queryNominatimBBox(box);
        }

        const fromLiveProvider = stations !== null;
        const entry: CacheEntry = {
            stations: stations ?? [],
            fromLiveProvider,
            // Shorter TTL if live providers failed so we recover promptly when upstream returns
            expiresAt: Date.now() + (fromLiveProvider ? TILE_CACHE_TTL_MS : 60_000),
        };
        setCachedTile(box.key, entry);
        return entry;
    })().finally(() => {
        inFlightTiles.delete(box.key);
    });

    inFlightTiles.set(box.key, promise);
    return promise;
}

function subsamplePolyline(coords: [number, number][], maxPoints: number = 220): [number, number][] {
    if (coords.length <= maxPoints) return coords;
    const out: [number, number][] = [];
    const step = (coords.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
        out.push(coords[Math.round(i * step)]);
    }
    return out;
}

function minDistanceToPolyline_m(
    lat: number,
    lng: number,
    polyline: [number, number][]
): number {
    let best = Infinity;
    for (let i = 0; i < polyline.length; i++) {
        const [pLng, pLat] = polyline[i];
        const d = haversineDistance(lat, lng, pLat, pLng);
        if (d < best) best = d;
    }
    return best;
}

/**
 * Deduplicate stations within ~300 m, keeping live OSM stations over fallback
 * and higher-power / named stations when merging duplicates.
 */
function deduplicateStations(stations: ChargingStation[]): ChargingStation[] {
    const sorted = [...stations].sort((a, b) => {
        const aLive = a.source !== 'corridor_fallback' ? 1 : 0;
        const bLive = b.source !== 'corridor_fallback' ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
        return b.power_kw - a.power_kw;
    });

    const kept: ChargingStation[] = [];
    const seenIds = new Set<number>();

    for (const st of sorted) {
        if (seenIds.has(st.id)) continue;
        const tooClose = kept.some((k) => haversineDistance(k.lat, k.lng, st.lat, st.lng) < 300);
        if (tooClose) continue;
        seenIds.add(st.id);
        kept.push(st);
    }

    return kept;
}

/**
 * Find EV charging stations along a route corridor with full resilience metadata.
 */
export async function findStationsAlongRouteWithMeta(
    routeCoords: [number, number][],
    corridorRadius_m: number = 35_000,
    maxNominatimFallbackTiles: number = MAX_LIVE_FALLBACK_TILES
): Promise<StationSearchResult> {
    if (routeCoords.length < 2) {
        return {
            stations: [],
            liveProvidersSucceeded: 0,
            liveProvidersFailed: 0,
            usedFallbackCatalog: false,
        };
    }

    const tiles = buildCorridorGridTiles(routeCoords, corridorRadius_m);
    const spine = subsamplePolyline(routeCoords, 220);

    // Choose an evenly distributed subset of tiles allowed to invoke rate-limited Nominatim fallback
    // so cold-start latency stays bounded even if all Overpass mirrors are down.
    const nominatimAllowedIndices = new Set<number>();
    if (maxNominatimFallbackTiles > 0) {
        if (tiles.length <= maxNominatimFallbackTiles) {
            tiles.forEach((_, idx) => nominatimAllowedIndices.add(idx));
        } else if (maxNominatimFallbackTiles === 1) {
            nominatimAllowedIndices.add(Math.floor(tiles.length / 2));
        } else {
            for (let k = 0; k < maxNominatimFallbackTiles; k++) {
                const idx = Math.round((k * (tiles.length - 1)) / (maxNominatimFallbackTiles - 1));
                nominatimAllowedIndices.add(idx);
            }
        }
    }

    let liveProvidersSucceeded = 0;
    let liveProvidersFailed = 0;
    const rawStations: ChargingStation[] = [];

    // Execute live tile queries with bounded concurrency (2) to prevent upstream rate-limit bans
    const concurrency = 2;
    for (let i = 0; i < tiles.length; i += concurrency) {
        const batch = tiles.slice(i, i + concurrency);
        const results = await Promise.all(
            batch.map((tile, offset) =>
                fetchTileStations(tile, nominatimAllowedIndices.has(i + offset))
            )
        );
        for (const res of results) {
            if (res.fromLiveProvider) liveProvidersSucceeded++;
            else liveProvidersFailed++;
            rawStations.push(...res.stations);
        }
    }

    // Filter live stations to corridor width (+5 km tolerance for polyline subsampling)
    const liveCorridorStations = rawStations.filter(
        (s) => minDistanceToPolyline_m(s.lat, s.lng, spine) <= corridorRadius_m + 5_000
    );

    // Merge verified Tier-3 corridor stations inside queried bounding boxes to bridge sparse rural
    // OpenStreetMap coverage or total upstream Overpass/Nominatim outages.
    let usedFallbackCatalog = false;
    const fallbackCandidates: ChargingStation[] = [];
    for (const tile of tiles) {
        for (const seed of queryFallbackStationsInBBox(tile.south, tile.west, tile.north, tile.east)) {
            fallbackCandidates.push({
                ...seed,
                available: true,
                source: 'corridor_fallback',
            });
        }
    }

    const filteredFallback = fallbackCandidates.filter(
        (s) => minDistanceToPolyline_m(s.lat, s.lng, spine) <= corridorRadius_m + 5_000
    );
    if (filteredFallback.length > 0) {
        usedFallbackCatalog = true;
    }

    const merged = deduplicateStations([...liveCorridorStations, ...filteredFallback]);
    console.log(
        `[ChargingStationService] Corridor tiles=${tiles.length}, liveOK=${liveProvidersSucceeded}, liveFail=${liveProvidersFailed}, liveStations=${liveCorridorStations.length}, fallbackStations=${filteredFallback.length}, merged=${merged.length}`
    );

    return {
        stations: merged,
        liveProvidersSucceeded,
        liveProvidersFailed,
        usedFallbackCatalog,
    };
}

/**
 * Backward-compatible wrapper returning only the station list.
 */
export async function findStationsAlongRoute(
    routeCoords: [number, number][],
    corridorRadius_m: number = 35_000,
    _maxSamplePoints?: number
): Promise<ChargingStation[]> {
    const res = await findStationsAlongRouteWithMeta(routeCoords, corridorRadius_m);
    return res.stations;
}

/**
 * Find charging stations near a single point (used for single-point lookups).
 */
export async function findStationsNearPoint(
    lat: number,
    lng: number,
    radiusMeters: number = 50_000
): Promise<ChargingStation[]> {
    const padDeg = radiusMeters / 111_000;
    const box: SpatialBBox = {
        key: `${(lat - padDeg).toFixed(2)},${(lng - padDeg).toFixed(2)},${(lat + padDeg).toFixed(2)},${(lng + padDeg).toFixed(2)}`,
        south: lat - padDeg,
        west: lng - padDeg,
        north: lat + padDeg,
        east: lng + padDeg,
    };
    const res = await fetchTileStations(box, true);
    const fallback = queryFallbackStationsInBBox(box.south, box.west, box.north, box.east).map(
        (seed): ChargingStation => ({ ...seed, available: true, source: 'corridor_fallback' })
    );
    return deduplicateStations([...res.stations, ...fallback]).filter(
        (s) => haversineDistance(lat, lng, s.lat, s.lng) <= radiusMeters
    );
}
