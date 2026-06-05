export interface VehicleState {
  batteryCapacityKWh: number;
  currentChargeLevelKWh: number;
  maxDischargeRateKW: number;
  vehicleWeightKg: number;
}

export interface RouteNode {
  latitude: number;
  longitude: number;
  elevationMeters: number;
  estimatedArrivalMins?: number;
}

export interface ChargerTelemetry {
  chargerId: string;
  latitude: number;
  longitude: number;
  availablePlugs: number;
  maxChargeRateKW: number;
  status: 'AVAILABLE' | 'IN_USE' | 'OFFLINE';
}

export interface RoutingPayload {
  start: RouteNode;
  destination: RouteNode;
  constraints: VehicleState;
}

export interface RoutingTelemetryMetrics {
  pathfindingLatencyMs: number;
  energyConservationScore: number; // 0 to 1 scale
  confidenceScore: number; // 0 to 1 scale representing route reliability
  totalEstimatedTimeMins: number;
  totalDistanceKm: number;
}
