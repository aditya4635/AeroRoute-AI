import { useState, useCallback } from 'react';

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

export interface RouteTelemetry {
    status: string;
    algorithm: string;
    latency: number;
    coordinates: number[][];
    chargingStops: ChargingStopInfo[];
    socProfile: SocWaypoint[];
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
    roadPath?: [number, number][];
    message?: string;
}

// Set backend URL (use relative path in browser to trigger proxy)
const BACKEND_URL = typeof window !== 'undefined' ? '' : (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000');

export const useEVRoute = () => {
    const [telemetry, setTelemetry] = useState<RouteTelemetry | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    const calculateOptimalRoute = useCallback(async (
        originLat: number, originLng: number, destLat: number, destLng: number,
        batteryLevel: number, batteryCapacityKwh: number, massKg: number, dragCoefficient: number, congestionLevel: string = 'light'
    ) => {
        setIsLoading(true);
        setError(null);

        try {
            // Call the backend API
            const response = await fetch(`${BACKEND_URL}/api/v1/route`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ originLat, originLng, destLat, destLng, batteryLevel, batteryCapacityKwh, massKg, dragCoefficient, congestionLevel }),
            });

            if (!response.ok) {
                let errorMessage = `Engine unreachable: ${response.status}`;
                try {
                    const errData = await response.json();
                    if (errData?.message) errorMessage = errData.message;
                } catch {
                    // Ignore non-JSON error body
                }
                throw new Error(errorMessage);
            }
            const data: RouteTelemetry = await response.json();

            if (data.status !== 'SUCCESS' && data.status !== 'CRITICAL_BATTERY_WARN') {
                throw new Error(data.message || 'Unknown Engine Error.');
            }

            // Use backend-verified road geometry when present; otherwise fetch via proxy
            if ((!data.roadPath || data.roadPath.length < 2) && data.coordinates && data.coordinates.length >= 2) {
                try {
                    const osrmResponse = await fetch(`${BACKEND_URL}/api/v1/osrm-proxy`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ coordinates: data.coordinates }),
                    });

                    if (osrmResponse.ok) {
                        const osrmData = await osrmResponse.json();
                        if (osrmData.code === 'Ok' && osrmData.routes?.[0]) {
                            // Convert GeoJSON [lng, lat] to Leaflet [lat, lng]
                            data.roadPath = osrmData.routes[0].geometry.coordinates.map(
                                (c: number[]) => [c[1], c[0]] as [number, number]
                            );
                        }
                    }
                } catch (osrmErr) {
                    // If OSRM fails, we'll just show the straight-line waypoints
                    console.warn('[useEVRoute] OSRM road path fetch failed, using waypoints only:', osrmErr);
                }
            }

            setTelemetry(data);

        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'Failed to complete route calculation.';
            console.error('Routing Error:', err);
            setError(message);
        } finally {
            setIsLoading(false);
        }
    }, []);

    return { telemetry, isLoading, error, calculateOptimalRoute };
};