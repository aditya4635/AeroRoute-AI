'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useEVRoute } from '../hooks/useEVRoute';

// Load the map dynamically so it doesn't break server-side rendering
const AeroMap = dynamic(() => import('../components/AeroMap'), {
    ssr: false,
    loading: () => (
        <div className="h-full w-full bg-yellow-100 flex items-center justify-center font-mono text-xl border-4 border-black">
            [ LOADING MAP... ]
        </div>
    )
});

interface VehicleProfile {
    name: string;
    batteryCapacityKwh: number;
    massKg: number;
    dragCoefficient: number;
}

// Available vehicle profiles
const VEHICLE_PROFILES: Record<string, VehicleProfile> = {
    paper_test_ev: {
        name: "Paper Test EV (10kWh)",
        batteryCapacityKwh: 10.0,
        massKg: 1500.0,
        dragCoefficient: 0.28
    },
    general: {
        name: "General EV (Standard Baseline)",
        batteryCapacityKwh: 60.0,
        massKg: 1800.0,
        dragCoefficient: 0.26
    },
    nexon_ev: {
        name: "Tata Nexon EV Max",
        batteryCapacityKwh: 40.5,
        massKg: 1400.0,
        dragCoefficient: 0.32
    },
    tesla_m3: {
        name: "Tesla Model 3 (Long Range)",
        batteryCapacityKwh: 75.0,
        massKg: 1835.0,
        dragCoefficient: 0.23
    }
};

export default function Dashboard() {
    const { telemetry, isLoading: routeLoading, error: routeError, calculateOptimalRoute } = useEVRoute();
    
    // UI State
    const [battery, setBattery] = useState<number>(75);
    const [originCity, setOriginCity] = useState<string>("New Delhi");
    const [destCity, setDestCity] = useState<string>("Mumbai");
    const [selectedProfile, setSelectedProfile] = useState<keyof typeof VEHICLE_PROFILES>('paper_test_ev'); 
    const [congestionLevel, setCongestionLevel] = useState<string>('light');
    const [isGeocoding, setIsGeocoding] = useState<boolean>(false);
    const [geoError, setGeoError] = useState<string | null>(null);

    const geocodeCity = async (cityName: string) => {
        const coordMatch = cityName.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
        if (coordMatch) {
            return {
                lat: parseFloat(coordMatch[1]),
                lng: parseFloat(coordMatch[2])
            };
        }

        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName)}`);
        if (!response.ok) {
            throw new Error(`Geocoding service unavailable (${response.status}) for [${cityName}].`);
        }
        const data = await response.json();
        
        if (data && data.length > 0) {
            return {
                lat: parseFloat(data[0].lat),
                lng: parseFloat(data[0].lon)
            };
        }
        throw new Error(`CRITICAL: Location [${cityName}] not found.`);
    };

    const handleCalculate = async () => {
        setGeoError(null);
        setIsGeocoding(true);

        try {
            const originCoords = await geocodeCity(originCity);
            const destCoords = await geocodeCity(destCity);

            const selectedVehicle = VEHICLE_PROFILES[selectedProfile];

            await calculateOptimalRoute(
                originCoords.lat, 
                originCoords.lng, 
                destCoords.lat, 
                destCoords.lng, 
                battery,
                selectedVehicle.batteryCapacityKwh, 
                selectedVehicle.massKg,         
                selectedVehicle.dragCoefficient,
                congestionLevel
            );
        } catch (err: any) {
            setGeoError(err.message);
        } finally {
            setIsGeocoding(false);
        }
    };

    const isBusy = routeLoading || isGeocoding;

    return (
        <div className="min-h-screen bg-[#f3f4f6] text-black p-6 font-mono selection:bg-emerald-400 selection:text-black">
            
            {/* BRUTALIST HEADER */}
            <header className="bg-emerald-400 border-4 border-black p-6 mb-8 shadow-[8px_8px_0px_0px_rgba(0,0,0,1)]">
                <h1 className="text-4xl md:text-6xl font-black tracking-tighter uppercase">
                    AeroRoute AI // Core
                </h1>
                <p className="text-md md:text-lg font-bold mt-2 border-t-2 border-black pt-2 uppercase tracking-tight">
                    PI-DDQN Physics-Informed Routing Pipeline
                </p>
            </header>

            {/* SCROLLABLE RESPONSIVE GRID */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
                
                {/* PANEL 1: CONTROL PARAMETERS */}
                <div className="bg-white border-4 border-black p-6 shadow-[8px_8px_0px_0px_rgba(0,0,0,1)]">
                    <h2 className="text-2xl font-black uppercase bg-black text-white p-2 mb-4 tracking-tight">
                        01 // INPUTS
                    </h2>
                    
                    <div className="space-y-4">
                        <div>
                            <label className="block text-sm font-black uppercase mb-1">Vehicle Origin Point</label>
                            <input 
                                type="text" 
                                value={originCity} 
                                onChange={e => setOriginCity(e.target.value)} 
                                className="w-full bg-white border-4 border-black p-3 font-bold text-lg focus:bg-yellow-50 outline-none transition-colors shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]" 
                            />
                        </div>

                        <div>
                            <label className="block text-sm font-black uppercase mb-1">Vehicle Destination</label>
                            <input 
                                type="text" 
                                value={destCity} 
                                onChange={e => setDestCity(e.target.value)} 
                                className="w-full bg-white border-4 border-black p-3 font-bold text-lg focus:bg-yellow-50 outline-none transition-colors shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]" 
                            />
                        </div>

                        <div className="pt-2">
                            <label className="block text-sm font-black uppercase mb-2">
                                Initial SoC: <span className="bg-black text-emerald-400 px-2 py-0.5">{battery}%</span>
                            </label>
                            <input 
                                type="range" 
                                min="10" max="100" 
                                value={battery} 
                                onChange={(e) => setBattery(Number(e.target.value))} 
                                className="w-full accent-black cursor-pointer border-2 border-black" 
                            />
                        </div>

                        {/* VEHICLE PROFILE SELECTOR */}
                        <div className="pt-2 border-t-4 border-black">
                            <label className="block text-sm font-black uppercase mb-2">Vehicle Profile</label>
                            <select
                                value={selectedProfile}
                                onChange={e => setSelectedProfile(e.target.value)}
                                className="w-full bg-white border-4 border-black p-3 font-bold text-lg focus:bg-yellow-50 outline-none transition-colors shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] cursor-pointer appearance-none"
                            >
                                {Object.entries(VEHICLE_PROFILES).map(([key, profile]) => (
                                    <option key={key} value={key}>{profile.name}</option>
                                ))}
                            </select>
                            <div className="mt-2 text-xs font-bold text-gray-500 uppercase flex gap-4">
                                <span>⚡ {VEHICLE_PROFILES[selectedProfile].batteryCapacityKwh} kWh</span>
                                <span>⚖️ {VEHICLE_PROFILES[selectedProfile].massKg} kg</span>
                                <span>💨 Cd: {VEHICLE_PROFILES[selectedProfile].dragCoefficient}</span>
                            </div>
                        </div>

                        {/* CONGESTION LEVEL SELECTOR */}
                        <div className="pt-2 border-t-4 border-black">
                            <label className="block text-sm font-black uppercase mb-2">Traffic Congestion</label>
                            <select
                                value={congestionLevel}
                                onChange={e => setCongestionLevel(e.target.value)}
                                className="w-full bg-white border-4 border-black p-3 font-bold text-lg focus:bg-yellow-50 outline-none transition-colors shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] cursor-pointer appearance-none"
                            >
                                <option value="light">Light (25% Active EVs)</option>
                                <option value="heavy">Heavy (50% Active EVs)</option>
                                <option value="gridlock">Gridlock (100% Active EVs)</option>
                            </select>
                        </div>
                    </div>

                    <button 
                        onClick={handleCalculate} 
                        disabled={isBusy} 
                        className="w-full mt-6 bg-yellow-300 hover:bg-yellow-200 text-black font-black text-xl py-4 px-4 border-4 border-black transition-transform active:translate-x-1 active:translate-y-1 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] active:shadow-none uppercase tracking-tight"
                    >
                        {isGeocoding ? '>> LOCATING...' : routeLoading ? '>> EXECUTING ROUTING...' : '>> ENGAGE ENGINE'}
                    </button>
                    
                    {(geoError || routeError) && (
                        <div className="bg-red-400 text-black mt-4 font-bold p-3 border-4 border-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
                            [ERROR] {geoError || routeError}
                        </div>
                    )}
                </div>

               {/* PANEL 2: LIVE TELEMETRY OUT */}
                <div className="bg-white border-4 border-black p-6 shadow-[8px_8px_0px_0px_rgba(0,0,0,1)]">
                    <h2 className="text-2xl font-black uppercase bg-black text-white p-2 mb-4 tracking-tight">
                        02 // TELEMETRY
                    </h2>
                    {telemetry ? (
                        <div className="space-y-3 font-bold text-lg">
                            
                            {/* DYNAMIC CONDITION BANNER */}
                            {telemetry.status === "CRITICAL_BATTERY_WARN" ? (
                                <div className="bg-red-500 text-white border-4 border-black p-3 font-black animate-bounce text-center text-sm uppercase">
                                    !! CRITICAL RANGE DEPLETION DETECTED !!
                                </div>
                            ) : telemetry.metrics?.constraintViolations > 0 ? (
                                <div className="bg-yellow-400 text-black border-4 border-black p-3 font-black text-center text-sm uppercase">
                                    Constraint Violation Detected
                                </div>
                            ) : (
                                <div className="bg-emerald-400 text-black border-4 border-black p-3 font-black text-center text-sm uppercase">
                                    Mission Success: Zero Violations
                                </div>
                            )}

                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Algorithm:</span>
                                <span className="border-2 border-black px-2 py-0.5 text-sm font-black bg-white">
                                    PI-DDQN
                                </span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Engine Latency:</span>
                                <span className="bg-black text-white px-2 py-0.5 font-black text-sm">{(telemetry.latency ?? 0).toFixed(2)} ms</span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Total Distance:</span>
                                <span className="font-black text-sm">{telemetry.metrics?.totalDistance_km?.toFixed(1)} km</span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Energy Consumption:</span>
                                <span className="text-blue-600 font-black text-sm">{telemetry.metrics?.energyConsumption_kWh_per_100km?.toFixed(2)} kWh/100km</span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Congestion Penalty:</span>
                                <span className="text-red-600 font-black text-sm">+{telemetry.metrics?.congestionPenalty_pct?.toFixed(1)}%</span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Actions Masked:</span>
                                <span className="text-purple-600 font-black text-sm">{telemetry.metrics?.actionsMasked} blocked</span>
                            </div>
                            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                <span className="uppercase text-sm">Charging Stops:</span>
                                <span className="font-black text-sm">{telemetry.metrics?.chargingStopsCount}</span>
                            </div>

                            {telemetry.elevationMetrics && (
                                <div className="flex justify-between items-center py-2 border-b-4 border-black">
                                    <span className="uppercase text-sm">Elevation (Climb / Drop):</span>
                                    <span className="font-black text-sm">
                                        +{telemetry.elevationMetrics.elevationGain_m}m / -{telemetry.elevationMetrics.elevationLoss_m}m
                                        <span className="ml-2 text-[10px] border border-black px-1 bg-yellow-100">
                                            {telemetry.elevationMetrics.source === 'open-meteo' ? 'DEM' : 'SYNTH'}
                                        </span>
                                    </span>
                                </div>
                            )}

                            {telemetry.routeComparison && (
                                telemetry.routeComparison.pathsDiverge ? (
                                    <div className="mt-4 border-4 border-black p-3 bg-emerald-50 text-xs space-y-2">
                                        <div className="font-black uppercase text-sm border-b-2 border-black pb-1">
                                            Dual Route Analysis (Divergent)
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="font-black text-emerald-700">● LOWEST ENERGY:</span>
                                            <span>{telemetry.routeComparison.lowestEnergyDistance_km.toFixed(1)} km · {telemetry.routeComparison.lowestEnergy_kWh.toFixed(1)} kWh · +{telemetry.routeComparison.lowestEnergyElevationGain_m}m</span>
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="font-black text-amber-600">╍ SHORTEST PATH:</span>
                                            <span>{telemetry.routeComparison.shortestDistance_km.toFixed(1)} km · {telemetry.routeComparison.shortest_kWh.toFixed(1)} kWh · +{telemetry.routeComparison.shortestElevationGain_m}m</span>
                                        </div>
                                        {telemetry.routeComparison.reason && (
                                            <div className="pt-1 border-t-2 border-black font-bold text-black">
                                                {telemetry.routeComparison.reason}
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="mt-3 border-2 border-black p-2 bg-gray-100 text-xs font-black uppercase text-center">
                                        Single Optimal Path: Shortest Distance = Lowest Energy
                                    </div>
                                )
                            )}
                            
                            {telemetry.chargingStops?.length > 0 && (
                                <div className="mt-4 border-4 border-black p-3 bg-yellow-50 text-sm">
                                    <h3 className="font-black uppercase mb-2">Charging Itinerary:</h3>
                                    {telemetry.chargingStops.map((stop, i) => (
                                        <div key={i} className="mb-2 last:mb-0 pb-2 border-b-2 border-black last:border-0">
                                            <div className="font-black">{stop.name}</div>
                                            <div className="text-xs">Power: {stop.power_kw} kW</div>
                                            <div className="text-xs">Time: {stop.chargeTime_mins} mins</div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="text-gray-500 font-bold p-4 border-4 border-dashed border-gray-400 text-center uppercase">
                            Awaiting Route Core Initialization...
                        </div>
                    )}
                </div>

                {/* PANEL 3: GEOSPATIAL PROJECTION ENGINE */}
                <div className="bg-white border-4 border-black p-6 shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] lg:col-span-3 min-h-[550px] relative flex flex-col">
                    <h2 className="text-2xl font-black uppercase bg-black text-white p-2 mb-4 tracking-tight">
                        03 // GEOSPATIAL PROJECTION
                    </h2>
                    <div className="border-4 border-black flex-grow min-h-[450px] overflow-hidden relative">
                        <AeroMap 
                            telemetry={telemetry} 
                            onMapClick={(lat: number, lng: number) => {
                                setDestCity(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
                            }} 
                        />
                        
                        {telemetry && (
                            <div className="absolute top-4 right-4 z-[1000] bg-white border-4 border-black p-3 font-black text-xs shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] uppercase space-y-1">
                                <p className="text-black">Charging Stops: {Math.max(0, telemetry.coordinates.length - 2)}</p>
                                <p className="text-emerald-600">Algorithm: PI-DDQN</p>
                                {telemetry.routeComparison?.pathsDiverge ? (
                                    <div className="pt-1 border-t-2 border-black space-y-1">
                                        <p className="text-emerald-700">━━ Lowest Energy ({telemetry.routeComparison.lowestEnergy_kWh.toFixed(1)} kWh)</p>
                                        <p className="text-amber-600">╍╍ Shortest Path ({telemetry.routeComparison.shortest_kWh.toFixed(1)} kWh)</p>
                                    </div>
                                ) : (
                                    <p className="text-gray-600">━━ Single Optimal Path</p>
                                )}
                            </div>
                        )}
                    </div>
                </div>

            </div>
        </div>
    );
}