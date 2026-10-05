import { Request, Response } from 'express';
import { z } from 'zod';
import { calculatePhysicsRoute, CongestionLevel } from '../services/RoutingService';

// Validate incoming payload
const RoutePayloadSchema = z.object({
    originLat: z.number().min(-90).max(90),
    originLng: z.number().min(-180).max(180),
    destLat: z.number().min(-90).max(90),
    destLng: z.number().min(-180).max(180),
    batteryLevel: z.number().min(0).max(100),
    // Physics settings
    batteryCapacityKwh: z.number().positive().default(60.0),
    massKg: z.number().positive().default(1800.0),
    dragCoefficient: z.number().positive().default(0.26),
    congestionLevel: z.enum(['light', 'heavy', 'gridlock']).default('light')
});

export const calculateOptimalRoute = async (req: Request, res: Response): Promise<void> => {
    try {
        // Parse and apply defaults
        const validatedData = RoutePayloadSchema.parse(req.body);

        // Call the real PI-DDQN physics engine
        const telemetry = await calculatePhysicsRoute({
            ...validatedData,
            congestionLevel: validatedData.congestionLevel as CongestionLevel
        });

        res.status(200).json(telemetry);

    } catch (error: any) {
        if (error instanceof z.ZodError) {
            res.status(400).json({ status: "CRITICAL_ERROR", message: "Invalid routing parameters.", details: error.errors });
            return;
        }
        res.status(500).json({ status: "CRITICAL_ERROR", message: error.message || "Routing Engine connection error." });
    }
};