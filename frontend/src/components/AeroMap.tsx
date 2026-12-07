'use client';

import { MapContainer, TileLayer, Polyline, Marker, Popup, useMapEvents, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useEffect } from 'react';

const originIcon = new L.Icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-green.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    shadowSize: [41, 41]
});

const destIcon = new L.Icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    shadowSize: [41, 41]
});

const chargerIcon = new L.Icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-blue.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    shadowSize: [41, 41]
});

interface ChargingStopInfo {
    name: string;
    lat: number;
    lng: number;
    operator: string;
    power_kw: number;
    socBefore_pct: number;
    socAfter_pct: number;
}

interface TelemetryData {
    coordinates: number[][];
    chargingStops?: ChargingStopInfo[];
    roadPath?: [number, number][];
    routeComparison?: {
        pathsDiverge: boolean;
        lowestEnergy_kWh: number;
        lowestEnergyDistance_km: number;
        lowestEnergyElevationGain_m: number;
        shortest_kWh: number;
        shortestDistance_km: number;
        shortestElevationGain_m: number;
        shortestRoadPath?: [number, number][];
    };
}

interface AeroMapProps {
    telemetry: TelemetryData | null;
    onMapClick: (lat: number, lng: number) => void;
}

function MapClickHandler({ onMapClick }: { onMapClick: (lat: number, lng: number) => void }) {
    useMapEvents({
        click(e) {
            onMapClick(e.latlng.lat, e.latlng.lng);
        },
    });
    return null;
}

function MapBoundsFitter({ positions }: { positions: [number, number][] }) {
    const map = useMap();
    useEffect(() => {
        if (positions.length >= 2) {
            const bounds = L.latLngBounds(positions);
            map.fitBounds(bounds, { padding: [50, 50] });
        }
    }, [map, positions]);
    return null;
}

export default function AeroMap({ telemetry, onMapClick }: AeroMapProps) {
    const defaultCenter: [number, number] = [20.5937, 78.9629];

    // Convert waypoints [lng, lat] -> Leaflet [lat, lng]
    const waypoints: [number, number][] = telemetry?.coordinates
        ? telemetry.coordinates.map((c: number[]) => [c[1], c[0]] as [number, number])
        : [];

    const roadPath = telemetry?.roadPath || [];
    const comparison = telemetry?.routeComparison;
    const pathsDiverge = Boolean(comparison?.pathsDiverge && comparison.shortestRoadPath?.length);
    const shortestRoadPath = pathsDiverge ? (comparison!.shortestRoadPath as [number, number][]) : [];

    const mapCenter = waypoints.length > 0 ? waypoints[0] : defaultCenter;
    const origin = waypoints.length > 0 ? waypoints[0] : null;
    const destination = waypoints.length > 1 ? waypoints[waypoints.length - 1] : null;
    const chargingStops = telemetry?.chargingStops || [];

    const samplePath = (pts: [number, number][]) =>
        pts.filter((_, idx) => idx % Math.max(1, Math.floor(pts.length / 25)) === 0);

    // Sample bounds across both routes when divergent so both corridors fit inside viewport
    const boundsPositions: [number, number][] = pathsDiverge
        ? [...waypoints, ...samplePath(roadPath), ...samplePath(shortestRoadPath)]
        : roadPath.length >= 2
          ? [...waypoints, ...samplePath(roadPath)]
          : waypoints;

    return (
        <MapContainer center={mapCenter} zoom={5} style={{ height: '100%', width: '100%', minHeight: '500px' }}>
            <TileLayer
                url="https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png"
                attribution='&copy; <a href="https://stadiamaps.com/">Stadia Maps</a>, &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            />
            <MapClickHandler onMapClick={onMapClick} />

            {/* Alternate Shortest-Distance Path (only drawn when it diverges from Lowest-Energy path) */}
            {pathsDiverge && shortestRoadPath.length >= 2 && (
                <Polyline
                    positions={shortestRoadPath}
                    color="#f59e0b"
                    weight={4}
                    opacity={0.85}
                    dashArray="8, 8"
                >
                    <Popup>
                        <strong>Shortest-Distance Path</strong><br />
                        Distance: {comparison!.shortestDistance_km.toFixed(1)} km<br />
                        Energy: {comparison!.shortest_kWh.toFixed(2)} kWh<br />
                        Elevation Climb: +{comparison!.shortestElevationGain_m} m
                    </Popup>
                </Polyline>
            )}

            {/* Primary Optimal Lowest-Energy Path (PI-DDQN) */}
            {roadPath.length > 0 && (
                <Polyline positions={roadPath} color="#10b981" weight={5} opacity={0.9}>
                    {comparison && (
                        <Popup>
                            <strong>{pathsDiverge ? 'Lowest-Energy Path (PI-DDQN)' : 'Optimal Path (Shortest = Lowest Energy)'}</strong><br />
                            Distance: {comparison.lowestEnergyDistance_km.toFixed(1)} km<br />
                            Energy: {comparison.lowestEnergy_kWh.toFixed(2)} kWh<br />
                            Elevation Climb: +{comparison.lowestEnergyElevationGain_m} m
                        </Popup>
                    )}
                </Polyline>
            )}

            {/* Fallback straight-line waypoints if roadPath is absent */}
            {roadPath.length === 0 && waypoints.length >= 2 && (
                <Polyline positions={waypoints} color="#3b82f6" weight={3} opacity={0.6} dashArray="10,8" />
            )}

            {/* Origin Marker */}
            {origin && (
                <Marker position={origin} icon={originIcon}>
                    <Popup><strong>Origin</strong></Popup>
                </Marker>
            )}

            {/* Charging Stops along Primary Route */}
            {chargingStops.map((stop, idx) => (
                <Marker key={`charger-${idx}`} position={[stop.lat, stop.lng]} icon={chargerIcon}>
                    <Popup>
                        <strong>{stop.name}</strong><br />
                        Operator: {stop.operator}<br />
                        Power: {stop.power_kw} kW<br />
                        SOC Entry: {stop.socBefore_pct}%<br />
                        SOC Exit: {stop.socAfter_pct}%
                    </Popup>
                </Marker>
            ))}

            {/* Destination Marker */}
            {destination && (
                <Marker position={destination} icon={destIcon}>
                    <Popup><strong>Destination</strong></Popup>
                </Marker>
            )}

            {boundsPositions.length >= 2 && <MapBoundsFitter positions={boundsPositions} />}
        </MapContainer>
    );
}
