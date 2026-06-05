import { Request, Response } from 'express';
import { z } from 'zod';
import { executeRoutingEngine } from '../services/CppBridgeService';
import { getOccupiedStations } from '../services/AvailabilityService';

// Expanded Schema to enforce vehicle physics payload constraints
const RoutePayloadSchema = z.object({
    originLat: z.number().min(-90).max(90),
    originLng: z.number().min(-180).max(180),
    destLat: z.number().min(-90).max(90),
    destLng: z.number().min(-180).max(180),
    batteryLevel: z.number().min(0).max(100),
    // Physics Parameters Validation
    batteryCapacityKwh: z.number().positive().default(60.0),
    massKg: z.number().positive().default(1800.0),
    dragCoefficient: z.number().positive().default(0.26)
});

export const calculateOptimalRoute = async (req: Request, res: Response): Promise<void> => {
    try {
        // Enforce parsing (will automatically apply defaults if fields are omitted)
        const validatedData = RoutePayloadSchema.parse(req.body);
        const occupiedStations = await getOccupiedStations();

        // Pass all 8 verified parameters to our IPC Bridge Service
        const telemetry = await executeRoutingEngine(
            validatedData.originLat,
            validatedData.originLng,
            validatedData.destLat,
            validatedData.destLng,
            validatedData.batteryLevel,
            validatedData.batteryCapacityKwh,
            validatedData.massKg,
            validatedData.dragCoefficient,
            occupiedStations
        );

        res.status(200).json(telemetry);

    } catch (error: any) {
        if (error instanceof z.ZodError) {
            res.status(400).json({ status: "CRITICAL_ERROR", message: "Invalid physics parameters.", details: error.errors });
            return;
        }
        res.status(500).json({ status: "CRITICAL_ERROR", message: error.message || "IPC Core connection error." });
    }
};