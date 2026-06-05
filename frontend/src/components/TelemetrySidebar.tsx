import React from 'react';
import { RoutingTelemetryMetrics } from '../types/telemetry';

interface TelemetrySidebarProps {
  metrics: RoutingTelemetryMetrics | null;
  isLoading: boolean;
  error: string | null;
}

export const TelemetrySidebar: React.FC<TelemetrySidebarProps> = ({ metrics, isLoading, error }) => {
  return (
    <aside className="w-80 h-screen bg-gray-900 border-r border-gray-800 flex flex-col p-6 text-gray-100 font-sans shadow-2xl transition-all duration-300">
      <div className="mb-8">
        <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
          AeroRoute Telemetry
        </h2>
        <p className="text-sm text-gray-400 mt-1">Real-time routing diagnostics</p>
      </div>

      {error ? (
        <div className="bg-red-900/50 border border-red-500/50 rounded-lg p-4 text-red-200 text-sm">
          <p className="font-semibold mb-1">Engine Error</p>
          <p>{error}</p>
        </div>
      ) : isLoading ? (
        <div className="flex-1 flex flex-col items-center justify-center space-y-4">
          <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm text-gray-400 animate-pulse">Calculating optimal route...</p>
        </div>
      ) : metrics ? (
        <div className="space-y-6 flex-1 overflow-y-auto pr-2 custom-scrollbar">
          <TelemetryCard
            label="Pathfinding Latency"
            value={`${metrics.pathfindingLatencyMs} ms`}
            description="Engine execution time"
            highlight={metrics.pathfindingLatencyMs > 50 ? 'warning' : 'success'}
          />
          <TelemetryCard
            label="Energy Conservation"
            value={`${(metrics.energyConservationScore * 100).toFixed(1)}%`}
            description="Estimated battery retention"
            highlight={metrics.energyConservationScore < 0.2 ? 'danger' : 'neutral'}
          />
          <TelemetryCard
            label="Confidence Score"
            value={`${(metrics.confidenceScore * 100).toFixed(1)}%`}
            description="Route reliability estimate"
            highlight={metrics.confidenceScore > 0.9 ? 'success' : 'neutral'}
          />
          <TelemetryCard
            label="Total Distance"
            value={`${metrics.totalDistanceKm.toFixed(1)} km`}
            description="Optimal physical path"
            highlight="neutral"
          />
          <TelemetryCard
            label="Est. Duration"
            value={`${metrics.totalEstimatedTimeMins} mins`}
            description="Including charging stops"
            highlight="neutral"
          />
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-gray-500 text-sm text-center">
          <p>No telemetry data available.<br/>Select a start and destination.</p>
        </div>
      )}

      <div className="mt-6 pt-6 border-t border-gray-800 text-xs text-gray-500 flex justify-between items-center">
        <span>Engine Status: <span className="text-green-400">Online</span></span>
        <span>v0.1.0-alpha</span>
      </div>
    </aside>
  );
};

interface TelemetryCardProps {
  label: string;
  value: string | number;
  description: string;
  highlight: 'success' | 'warning' | 'danger' | 'neutral';
}

const TelemetryCard: React.FC<TelemetryCardProps> = ({ label, value, description, highlight }) => {
  const getHighlightColor = () => {
    switch (highlight) {
      case 'success': return 'text-green-400';
      case 'warning': return 'text-yellow-400';
      case 'danger': return 'text-red-400';
      default: return 'text-white';
    }
  };

  return (
    <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 hover:bg-gray-800 transition-colors duration-200 group">
      <h3 className="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1">{label}</h3>
      <div className={`text-2xl font-mono font-medium tracking-tight ${getHighlightColor()} mb-1 transition-transform transform group-hover:scale-[1.02] origin-left`}>
        {value}
      </div>
      <p className="text-xs text-gray-500">{description}</p>
    </div>
  );
};
