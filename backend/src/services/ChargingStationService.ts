/**
 * ChargingStationService.ts
 * 
 * Fetches REAL charging station data from OpenStreetMap via the
 * Overpass API. Replaces the paper's SG-GAN synthetic topology
 * with actual infrastructure data.
 * 
 * No API key required — Overpass is fully open.
 */

export interface ChargingStation {
    id: number;
    name: string;
    lat: number;
    lng: number;
    operator: string;
    power_kw: number;   // max charging power
    sockets: number;    // number of plugs
    available: boolean; // simulated availability
}

interface OverpassNode {
    type: string;
    id: number;
    lat: number;
    lon: number;
    tags?: Record<string, string>;
}

/**
 * Query Overpass API for EV charging stations in a circular area.
 */
async function queryOverpass(lat: number, lng: number, radiusMeters: number): Promise<OverpassNode[]> {
    const query = `
        [out:json][timeout:25];
        (
          node["amenity"="charging_station"](around:${radiusMeters},${lat},${lng});
        );
        out body;
    `;

    const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
    });

    if (!response.ok) {
        console.warn(`[ChargingStationService] Overpass returned ${response.status}`);
        return [];
    }

    const data = await response.json();
    return (data.elements || []) as OverpassNode[];
}

/**
 * Parse an Overpass node into our ChargingStation structure.
 */
function parseStation(node: OverpassNode): ChargingStation {
    const tags = node.tags || {};

    // Try to extract charging power from tags
    let power_kw = 50; // default DC fast charger
    if (tags['socket:type2:output']) {
        const parsed = parseFloat(tags['socket:type2:output']);
        if (!isNaN(parsed)) power_kw = parsed;
    } else if (tags['charging_station:output']) {
        const parsed = parseFloat(tags['charging_station:output']);
        if (!isNaN(parsed)) power_kw = parsed;
    }

    // Count sockets
    let sockets = 1;
    const capacityStr = tags['capacity'] || tags['sockets'] || '1';
    const parsedSockets = parseInt(capacityStr, 10);
    if (!isNaN(parsedSockets) && parsedSockets > 0) sockets = parsedSockets;

    return {
        id: node.id,
        name: tags['name'] || tags['operator'] || `Charging Station #${node.id}`,
        lat: node.lat,
        lng: node.lon,
        operator: tags['operator'] || 'Unknown',
        power_kw,
        sockets,
        available: true, // will be filtered by AvailabilityService
    };
}

/**
 * Find real charging stations along a route corridor.
 * 
 * Samples points along the route polyline and queries Overpass
 * for stations within the specified corridor width.
 * 
 * @param routeCoords Array of [lng, lat] from OSRM geometry
 * @param corridorRadius_m Corridor half-width in meters (default 30km)
 * @param maxSamplePoints Max number of sample points along route
 */
export async function findStationsAlongRoute(
    routeCoords: [number, number][],
    corridorRadius_m: number = 30_000,
    maxSamplePoints: number = 8
): Promise<ChargingStation[]> {
    if (routeCoords.length < 2) return [];

    // Sample evenly-spaced points along the route polyline
    const sampleIndices: number[] = [];
    const step = Math.max(1, Math.floor(routeCoords.length / maxSamplePoints));
    for (let i = 0; i < routeCoords.length; i += step) {
        sampleIndices.push(i);
    }
    // Always include the last point
    if (sampleIndices[sampleIndices.length - 1] !== routeCoords.length - 1) {
        sampleIndices.push(routeCoords.length - 1);
    }

    // Query Overpass for each sample point (with dedup)
    const seenIds = new Set<number>();
    const allStations: ChargingStation[] = [];

    // Run queries in parallel (max 3 concurrent to respect Overpass rate limits)
    const batchSize = 3;
    for (let b = 0; b < sampleIndices.length; b += batchSize) {
        const batch = sampleIndices.slice(b, b + batchSize);
        const promises = batch.map(idx => {
            const [lng, lat] = routeCoords[idx];
            return queryOverpass(lat, lng, corridorRadius_m).catch(err => {
                console.warn(`[ChargingStationService] Overpass query failed:`, err);
                return [] as OverpassNode[];
            });
        });

        const results = await Promise.all(promises);

        for (const nodes of results) {
            for (const node of nodes) {
                if (!seenIds.has(node.id)) {
                    seenIds.add(node.id);
                    allStations.push(parseStation(node));
                }
            }
        }

        // Small delay between batches to respect Overpass rate limits
        if (b + batchSize < sampleIndices.length) {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
    }

    console.log(`[ChargingStationService] Found ${allStations.length} unique stations along route corridor`);
    return allStations;
}

/**
 * Find charging stations near a single point.
 * Used for finding the nearest CS when SOC is low.
 */
export async function findStationsNearPoint(
    lat: number,
    lng: number,
    radiusMeters: number = 50_000
): Promise<ChargingStation[]> {
    const nodes = await queryOverpass(lat, lng, radiusMeters);
    return nodes.map(parseStation);
}
