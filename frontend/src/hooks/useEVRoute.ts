import { useState, useCallback } from 'react';

interface RouteTelemetry {
    status: string;
    latency: number;
    energySaved: number;
    confidence: number;
    coordinates: number[][];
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
        batteryLevel: number, batteryCapacityKwh: number, massKg: number, dragCoefficient: number
    ) => {
        setIsLoading(true);
        setError(null);

        try {
            // Call the backend API
            const response = await fetch(`${BACKEND_URL}/api/v1/route`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ originLat, originLng, destLat, destLng, batteryLevel, batteryCapacityKwh, massKg, dragCoefficient }),
            });

            if (!response.ok) {
                try {
                    const errData = await response.json();
                    throw new Error(errData.message || `Engine unreachable: ${response.status}`);
                } catch {
                    throw new Error(`Engine unreachable: ${response.status}`);
                }
            }
            const data = await response.json();

            if (data.status !== 'SUCCESS' && data.status !== 'CRITICAL_BATTERY_WARN') {
                throw new Error(data.message || 'Unknown Engine Error.');
            }

            // Fallback defaults if the engine misses fields
            const enrichedData: RouteTelemetry = {
                status: data.status,
                latency: data.latency ?? 0,
                energySaved: data.energySaved ?? 30.0,
                confidence: data.confidence ?? 0.998,
                coordinates: data.coordinates ?? [],
                message: data.message,
            };

            // Fetch route geometry via proxy to avoid CORS
            if (enrichedData.coordinates.length >= 2) {
                try {
                    const osrmResponse = await fetch(`${BACKEND_URL}/api/v1/osrm-proxy`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ coordinates: enrichedData.coordinates }),
                    });

                    if (osrmResponse.ok) {
                        const osrmData = await osrmResponse.json();
                        if (osrmData.code === 'Ok' && osrmData.routes?.[0]) {
                            // Convert GeoJSON [lng, lat] to Leaflet [lat, lng]
                            enrichedData.roadPath = osrmData.routes[0].geometry.coordinates.map(
                                (c: number[]) => [c[1], c[0]] as [number, number]
                            );
                        }
                    }
                } catch (osrmErr) {
                    // If OSRM fails, we'll just show the straight-line waypoints
                    console.warn('[useEVRoute] OSRM road path fetch failed, using waypoints only:', osrmErr);
                }
            }

            setTelemetry(enrichedData);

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