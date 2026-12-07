/**
 * PhysicsEngine.ts
 * 
 * Implements the exact energy consumption and congestion models
 * from the research paper:
 * "Physics-Informed Double Deep Q-Networks for Scalable and
 *  Energy-Efficient EV Routing"
 *
 * References:
 *   - Eq 5: Traction force & mechanical power
 *   - Eq 6: Net electrical energy with regenerative braking
 *   - Eq 7: BPR congestion factor
 *   - Eq 8: Travel time with congestion + charging dwell
 *   - Eq 9: Congestion-adjusted energy
 *   - Table II: All physical constants
 */

// ──────────────────────────────────────────────
// Table II — Physical Constants (Paper-exact)
// ──────────────────────────────────────────────
export const PHYSICS = {
    AIR_DENSITY: 1.225,          // ρ  [kg/m³]
    DRAG_COEFF: 0.28,            // Cd (default, overridden by vehicle profile)
    FRONTAL_AREA: 2.3,           // A  [m²]
    ROLLING_RESISTANCE: 0.01,    // Cr
    VEHICLE_MASS: 1500,          // m  [kg] (default, overridden by vehicle profile)
    GRAVITY: 9.81,               // g  [m/s²]
    DRIVETRAIN_EFFICIENCY: 0.85, // η
    REGEN_EFFICIENCY: 0.80,      // 80% kinetic energy recovery
    MAX_CONGESTION_PENALTY: 0.20,// +20% at δ = 1.0
    SOC_THRESHOLD: 0.25,        // 25% SOC reroute threshold
    CHARGE_TARGET_SOC: 0.90,     // Charge up to 90%
} as const;

export interface VehicleParams {
    massKg: number;
    dragCoefficient: number;
    frontalArea: number;
    batteryCapacityKwh: number;
    initialSocPct: number; // 0–100
}

export interface SegmentPhysics {
    distance_m: number;
    speed_ms: number;         // average speed [m/s]
    grade_deg: number;        // road grade [degrees]
    congestionRatio: number;  // flow/capacity [0–1]
}

export interface EnergyResult {
    grossEnergy_kWh: number;  // energy before regen
    regenEnergy_kWh: number;  // recovered via regen braking
    netEnergy_kWh: number;    // net energy consumed (can be negative on steep downhill)
    congestionEnergy_kWh: number; // final after congestion penalty
    tractionForce_N: number;
    mechanicalPower_W: number;
}

/**
 * Eq 5 — Compute traction force on a road segment.
 * F_total = F_aero + F_rolling + F_grade
 */
export function computeTractionForce(
    speed_ms: number,
    grade_deg: number,
    vehicle: VehicleParams
): number {
    const gradeRad = (grade_deg * Math.PI) / 180;

    // Aerodynamic drag: 0.5 * ρ * Cd * A * v²
    const F_aero = 0.5 * PHYSICS.AIR_DENSITY * vehicle.dragCoefficient
                   * vehicle.frontalArea * speed_ms * speed_ms;

    // Rolling resistance: Cr * m * g * cos(θ)
    const F_rolling = PHYSICS.ROLLING_RESISTANCE * vehicle.massKg
                      * PHYSICS.GRAVITY * Math.cos(gradeRad);

    // Grade resistance: m * g * sin(θ)
    const F_grade = vehicle.massKg * PHYSICS.GRAVITY * Math.sin(gradeRad);

    return F_aero + F_rolling + F_grade;
}

/**
 * Eq 5-6 — Compute net electrical energy for a road segment.
 * Includes regenerative braking recovery on downhill/decel segments.
 */
export function computeSegmentEnergy(segment: SegmentPhysics, vehicle: VehicleParams): EnergyResult {
    const { distance_m, speed_ms, grade_deg } = segment;
    
    if (distance_m <= 0 || speed_ms <= 0) {
        return {
            grossEnergy_kWh: 0, regenEnergy_kWh: 0, netEnergy_kWh: 0,
            congestionEnergy_kWh: 0, tractionForce_N: 0, mechanicalPower_W: 0,
        };
    }

    const tractionForce = computeTractionForce(speed_ms, grade_deg, vehicle);
    const mechanicalPower = tractionForce * speed_ms; // [W]

    // Eq 6 — Electrical energy
    // E = (F_total * d) / η   [Joules → kWh]
    const J_to_kWh = 1 / 3_600_000;

    let grossEnergy_kWh: number;
    let regenEnergy_kWh = 0;

    if (tractionForce >= 0) {
        // Positive traction → consuming energy
        grossEnergy_kWh = (tractionForce * distance_m) / PHYSICS.DRIVETRAIN_EFFICIENCY * J_to_kWh;
    } else {
        // Negative traction (steep downhill) → potential regen
        grossEnergy_kWh = (tractionForce * distance_m) / PHYSICS.DRIVETRAIN_EFFICIENCY * J_to_kWh;
        // grossEnergy_kWh is negative here
        regenEnergy_kWh = Math.abs(grossEnergy_kWh) * PHYSICS.REGEN_EFFICIENCY;
        grossEnergy_kWh = 0; // no consumption
    }

    const netEnergy_kWh = grossEnergy_kWh - regenEnergy_kWh;

    // Eq 9 — Apply congestion penalty on positive traction energy; preserve downhill regen credit
    const congestionFactor = computeCongestionFactor(segment.congestionRatio);
    const congestionEnergy_kWh =
        netEnergy_kWh >= 0
            ? netEnergy_kWh * (1 + PHYSICS.MAX_CONGESTION_PENALTY * congestionFactor)
            : netEnergy_kWh;

    return {
        grossEnergy_kWh,
        regenEnergy_kWh,
        netEnergy_kWh,
        congestionEnergy_kWh,
        tractionForce_N: tractionForce,
        mechanicalPower_W: mechanicalPower,
    };
}

/**
 * Eq 7 — Bureau of Public Roads (BPR) congestion factor.
 * δ_ij = (flow_ij / capacity_ij)^4
 */
export function computeCongestionFactor(flowRatio: number): number {
    const clamped = Math.max(0, Math.min(1, flowRatio));
    return Math.pow(clamped, 4);
}

/**
 * Eq 8 — Travel time with congestion delays and charging dwell.
 * t_total = (d / v) * (1 + α * δ^β) + t_charge
 * 
 * Using BPR standard: α = 0.15, β = 4 (Bureau of Public Roads, 1964)
 */
export function computeTravelTime(
    distance_m: number,
    freeFlowSpeed_ms: number,
    congestionRatio: number,
    chargeDwell_s: number = 0
): number {
    if (distance_m <= 0 || freeFlowSpeed_ms <= 0) return chargeDwell_s;

    const freeFlowTime = distance_m / freeFlowSpeed_ms; // [seconds]
    const bprAlpha = 0.15;
    const bprBeta = 4;
    const congestedTime = freeFlowTime * (1 + bprAlpha * Math.pow(congestionRatio, bprBeta));

    return congestedTime + chargeDwell_s;
}

/**
 * Compute charging dwell time in seconds.
 * Time = (energy_to_add_kWh / charging_rate_kW) * 3600
 */
export function computeChargingTime(
    currentSoc_pct: number,
    targetSoc_pct: number,
    batteryCapacity_kWh: number,
    chargingRate_kW: number = 50 // 50 kW DC fast charger default
): number {
    const energyNeeded = batteryCapacity_kWh * (targetSoc_pct - currentSoc_pct) / 100;
    if (energyNeeded <= 0) return 0;
    return (energyNeeded / chargingRate_kW) * 3600; // seconds
}

/**
 * Convert congestion level string to flow ratio.
 * Matches Table IV from the paper.
 */
export function congestionLevelToRatio(level: 'light' | 'heavy' | 'gridlock'): number {
    switch (level) {
        case 'light':    return 0.25;
        case 'heavy':    return 0.50;
        case 'gridlock': return 1.00;
        default:         return 0.25;
    }
}

/**
 * Estimate road grade from elevation change over distance.
 */
export function estimateGrade(elevationChange_m: number, distance_m: number): number {
    if (distance_m <= 0) return 0;
    const slopeRatio = elevationChange_m / distance_m;
    return Math.atan(slopeRatio) * (180 / Math.PI); // degrees
}

/**
 * Haversine distance between two coordinates [degrees].
 * Returns distance in meters.
 */
export function haversineDistance(
    lat1: number, lon1: number,
    lat2: number, lon2: number
): number {
    const R = 6_371_000; // Earth radius in meters
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2
            + Math.cos(lat1 * Math.PI / 180)
            * Math.cos(lat2 * Math.PI / 180)
            * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Energy consumption rate in kWh/100km for a given speed and vehicle.
 * Useful for quick estimates.
 */
export function energyPer100km(speed_ms: number, vehicle: VehicleParams, congestionRatio: number = 0): number {
    const result = computeSegmentEnergy(
        { distance_m: 100_000, speed_ms, grade_deg: 0, congestionRatio },
        vehicle
    );
    return result.congestionEnergy_kWh;
}
