'use client';

import { MapContainer, TileLayer, Polyline, Marker, Popup, useMapEvents, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useEffect } from 'react';

// Distinct marker icons for each waypoint type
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

interface TelemetryData {
    coordinates: number[][];
    roadPath?: [number, number][];
}

interface AeroMapProps {
    telemetry: TelemetryData | null;
    onMapClick: (lat: number, lng: number) => void;
}

// Capture Map Clicks
function MapClickHandler({ onMapClick }: { onMapClick: (lat: number, lng: number) => void }) {
    useMapEvents({
        click(e) {
            onMapClick(e.latlng.lat, e.latlng.lng);
        },
    });
    return null;
}

// Auto-fit bounds when route changes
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

    // Convert C++ waypoints [lng, lat] -> Leaflet [lat, lng]
    const waypoints: [number, number][] = telemetry?.coordinates
        ? telemetry.coordinates.map((c: number[]) => [c[1], c[0]] as [number, number])
        : [];

    // The physical road path from OSRM (already in [lat, lng] from the hook)
    const roadPath = telemetry?.roadPath || [];
    const mapCenter = waypoints.length > 0 ? waypoints[0] : defaultCenter;

    // Split waypoints: first = origin, last = destination, middle = available charging stops
    const origin = waypoints.length > 0 ? waypoints[0] : null;
    const destination = waypoints.length > 1 ? waypoints[waypoints.length - 1] : null;
    const chargingStops = waypoints.length > 2 ? waypoints.slice(1, -1) : [];

    return (
        <MapContainer center={mapCenter} zoom={5} style={{ height: '100%', width: '100%', minHeight: '500px' }}>
            <TileLayer url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png" />
            <MapClickHandler onMapClick={onMapClick} />

            {/* Draw the Physical Road Path */}
            {roadPath.length > 0 && (
                <Polyline positions={roadPath} color="#10b981" weight={4} opacity={0.8} />
            )}

            {/* Fallback: draw straight line between C++ waypoints if no OSRM road path */}
            {roadPath.length === 0 && waypoints.length >= 2 && (
                <Polyline positions={waypoints} color="#3b82f6" weight={3} opacity={0.6} dashArray="10,8" />
            )}

            {/* Origin Marker (Green) */}
            {origin && (
                <Marker position={origin} icon={originIcon}>
                    <Popup><strong>Origin</strong></Popup>
                </Marker>
            )}

            {/* Available Charging Stops (Blue) — these are the ones the C++ engine selected based on vehicle physics and station availability */}
            {chargingStops.map((pos, idx) => (
                <Marker key={`charger-${idx}`} position={pos} icon={chargerIcon}>
                    <Popup>
                        <strong>Charging Stop #{idx + 1}</strong><br />
                        Status: Available
                    </Popup>
                </Marker>
            ))}

            {/* Destination Marker (Red) */}
            {destination && (
                <Marker position={destination} icon={destIcon}>
                    <Popup><strong>Destination</strong></Popup>
                </Marker>
            )}

            {/* Auto-fit the map to show the full route */}
            {waypoints.length >= 2 && <MapBoundsFitter positions={waypoints} />}
        </MapContainer>
    );
}