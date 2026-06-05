'use client';

import React, { useState } from 'react';

export interface RouteRequestPayload {
  origin: { latitude: number; longitude: number };
  destination: { latitude: number; longitude: number };
  currentBatteryPercentage: number;
  vehicleModel: string;
}

interface InputPanelProps {
  onCalculateRoute: (payload: RouteRequestPayload) => void;
  isLoading: boolean;
}

export const InputPanel: React.FC<InputPanelProps> = ({ onCalculateRoute, isLoading }) => {
  const [startLat, setStartLat] = useState('37.7749'); // Default: SF
  const [startLng, setStartLng] = useState('-122.4194');
  const [destLat, setDestLat] = useState('34.0522'); // Default: LA
  const [destLng, setDestLng] = useState('-118.2437');
  const [battery, setBattery] = useState(80);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onCalculateRoute({
      origin: { latitude: parseFloat(startLat), longitude: parseFloat(startLng) },
      destination: { latitude: parseFloat(destLat), longitude: parseFloat(destLng) },
      currentBatteryPercentage: battery,
      vehicleModel: 'Aero Model S',
    });
  };

  return (
    <div className="w-80 h-screen bg-gray-900 border-r border-gray-800 p-6 flex flex-col text-gray-200 font-sans shadow-2xl relative z-10">
      <div className="mb-8">
        <h1 className="text-2xl font-black tracking-tighter bg-gradient-to-r from-blue-400 to-indigo-500 bg-clip-text text-transparent">
          AeroRoute AI
        </h1>
        <p className="text-xs text-gray-500 mt-1 uppercase tracking-widest font-semibold">Mission Control</p>
      </div>

      <form onSubmit={handleSubmit} className="flex-1 space-y-6">
        {/* Origin Input */}
        <div className="space-y-3">
          <label className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Origin (Lat/Lng)</label>
          <div className="flex gap-2">
            <input 
              type="number" step="any" required 
              value={startLat} onChange={e => setStartLat(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-md py-2 px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              placeholder="Latitude"
            />
            <input 
              type="number" step="any" required 
              value={startLng} onChange={e => setStartLng(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-md py-2 px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              placeholder="Longitude"
            />
          </div>
        </div>

        {/* Destination Input */}
        <div className="space-y-3">
          <label className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Destination (Lat/Lng)</label>
          <div className="flex gap-2">
            <input 
              type="number" step="any" required 
              value={destLat} onChange={e => setDestLat(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-md py-2 px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              placeholder="Latitude"
            />
            <input 
              type="number" step="any" required 
              value={destLng} onChange={e => setDestLng(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-md py-2 px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              placeholder="Longitude"
            />
          </div>
        </div>

        {/* Battery Slider */}
        <div className="space-y-3 pt-4 border-t border-gray-800">
          <div className="flex justify-between items-center">
            <label className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Current Charge</label>
            <span className={`text-sm font-mono font-bold ${battery < 20 ? 'text-red-400' : 'text-green-400'}`}>{battery}%</span>
          </div>
          <input 
            type="range" min="1" max="100" 
            value={battery} onChange={e => setBattery(Number(e.target.value))}
            className="w-full accent-blue-500 cursor-pointer h-2 bg-gray-700 rounded-lg appearance-none"
          />
        </div>

        {/* Submit Button */}
        <div className="pt-8 mt-auto">
          <button 
            type="submit" 
            disabled={isLoading}
            className={`w-full py-3 rounded-lg font-bold tracking-wide transition-all transform active:scale-95 flex justify-center items-center gap-2
              ${isLoading 
                ? 'bg-blue-600/50 text-blue-200 cursor-not-allowed' 
                : 'bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-500/20 hover:shadow-blue-500/40'
              }`}
          >
            {isLoading ? (
              <>
                <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                Engaging Core...
              </>
            ) : (
              'Calculate Route'
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
