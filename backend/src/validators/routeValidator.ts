import { z } from 'zod';

const CoordinateSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  elevationMeters: z.number().optional().default(0),
});

export const RouteRequestSchema = z.object({
  origin: CoordinateSchema,
  destination: CoordinateSchema,
  currentBatteryPercentage: z.number().min(0).max(100),
  vehicleModel: z.string().min(1),
  // Additional constraints could be inferred from vehicleModel in a real app
});

export type RouteRequestDto = z.infer<typeof RouteRequestSchema>;
