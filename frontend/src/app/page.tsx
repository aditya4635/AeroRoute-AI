'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useEVRoute } from '../hooks/useEVRoute';

// Dynamically import the map to bypass Next.js SSR issues
const AeroMap = dynamic(() => import('../components/AeroMap'), {
    ssr: false,
    loading: () => (
        <div className="h-full w-full bg-yellow-100 flex items-center justify-center font-mono text-xl border-4 border-black">
            [ LOADING GEOSPATIAL CORE... ]
        </div>
    )
});

export interface VehicleProfile {
    name: string;
    batteryCapacityKwh: number;
    massKg: number;
    dragCoefficient: number;
}

// 1. Define the Profile Registry with the General EV as the default
export const VEHICLE_PROFILES: Record<string, VehicleProfile> = {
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

// Example React/Next.js UI Implementation State
// const [selectedProfile, setSelectedProfile] = useState<keyof typeof VEHICLE_PROFILES>('general');

export default function Dashboard() {
    const { telemetry, isLoading: routeLoading, error: routeError, calculateOptimalRoute } = useEVRoute();
    
    // UI State
    const [battery, setBattery] = useState<number>(75);
    const [originCity, setOriginCity] = useState<string>("New Delhi");
    const [destCity, setDestCity] = useState<string>("Mumbai");
   const [selectedProfile, setSelectedProfile] = useState<keyof typeof VEHICLE_PROFILES>('general'); 
    const [isGeocoding, setIsGeocoding] = useState<boolean>(false);
    const [geoError, setGeoError] = useState<string | null>(null);

    const geocodeCity = async (cityName: string) => {
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName)}`);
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
                battery,selectedVehicle.batteryCapacityKwh, 
            selectedVehicle.massKg,         
            selectedVehicle.dragCoefficient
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
                    High-Performance C++ Telematics & PI-DQN Routing Pipeline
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
                            <div className="mt-2 text-xs font-bold text-gray-500 uppercase space-y-0.5">
                                <p>Battery: {VEHICLE_PROFILES[selectedProfile].batteryCapacityKwh} kWh</p>
                                <p>Mass: {VEHICLE_PROFILES[selectedProfile].massKg} kg</p>
                                <p>Cd: {VEHICLE_PROFILES[selectedProfile].dragCoefficient}</p>
                            </div>
                        </div>
                    </div>

                    <button 
                        onClick={handleCalculate} 
                        disabled={isBusy} 
                        className="w-full mt-6 bg-yellow-300 hover:bg-yellow-200 text-black font-black text-xl py-4 px-4 border-4 border-black transition-transform active:translate-x-1 active:translate-y-1 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] active:shadow-none uppercase tracking-tight"
                    >
                        {isGeocoding ? '>> LOCATING...' : routeLoading ? '>> EXECUTING C++...' : '>> ENGAGE ENGINE'}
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
        <div className="space-y-4 font-bold text-lg">
            
            {/* DYNAMIC CONDITION BANNER */}
            {telemetry.status === "CRITICAL_BATTERY_WARN" ? (
                <div className="bg-red-500 text-white border-4 border-black p-3 font-black animate-bounce text-center text-sm uppercase">
                    !! CRITICAL RANGE DEPLETION DETECTED: ENFORCING EMERGENCY CHARGER INTERCEPT !!
                </div>
            ) : (
                <div className="bg-emerald-400 text-black border-4 border-black p-2 font-black text-center text-sm uppercase">
                    System Nominal // Safe Range Verified
                </div>
            )}

            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                <span className="uppercase">Core State:</span>
                <span className={`border-2 border-black px-2 py-0.5 text-sm font-black ${telemetry.status === "CRITICAL_BATTERY_WARN" ? "bg-red-500 text-white" : "bg-emerald-400 text-black"}`}>
                    {telemetry.status}
                </span>
            </div>
            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                <span className="uppercase">C++ Latency:</span>
                <span className="bg-black text-white px-2 py-0.5 font-black">{(telemetry.latency ?? 0).toFixed(4)} ms</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                <span className="uppercase">Energy Saved:</span>
                <span className="text-emerald-600 font-black">+{(telemetry.energySaved ?? 0).toFixed(2)}%</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b-4 border-black">
                <span className="uppercase">AI Confidence:</span>
                <span className={`${(telemetry.confidence ?? 0) < 0.90 ? "text-red-600" : "text-black"} font-black`}>
                    {((telemetry.confidence ?? 0) * 100).toFixed(2)}%
                </span>
            </div>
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
                            <div className="absolute top-4 right-4 z-[1000] bg-white border-4 border-black p-3 font-black text-xs shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] uppercase">
                                <p className="text-black">Charging Stops: {Math.max(0, telemetry.coordinates.length - 2)}</p>
                                <p className="text-emerald-600 mt-1">Algorithm: PI-DQN</p>
                                <p className="text-gray-500 mt-1">Status: Available Only</p>
                            </div>
                        )}
                    </div>
                </div>

            </div>
        </div>
    );
}