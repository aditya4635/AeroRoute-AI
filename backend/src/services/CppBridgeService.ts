import { execFile } from 'child_process';
import path from 'path';

export const executeRoutingEngine = async (
    originLat: number, 
    originLng: number, 
    destLat: number, 
    destLng: number, 
    batteryLevel: number,
    batteryCapacityKwh: number,
    massKg: number,
    dragCoefficient: number,
    occupiedStations: string[]
): Promise<any> => {
    return new Promise((resolve, reject) => {
        // Path to the compiled C++ binary
        let enginePath = process.env.ENGINE_PATH 
            || path.join(process.cwd(), 'core_engine');
        
        if (!path.isAbsolute(enginePath)) {
            enginePath = path.resolve(process.cwd(), enginePath);
        }
        
        // Setup command line arguments
        const args = [
            String(originLat),
            String(originLng),
            String(destLat),
            String(destLng),
            String(batteryLevel),
            String(batteryCapacityKwh),
            String(massKg),
            String(dragCoefficient),
            occupiedStations.join(',')
        ];

        // Run the C++ engine
        execFile(enginePath, args, (error, stdout, stderr) => {
            // Handle process errors
            if (error && !stdout) {
                console.error("Engine process error:", error);
                if (stderr) console.error("Engine stderr:", stderr);
                return reject(new Error("Failed to execute the C++ core engine."));
            }

            // Parse the JSON output
            try {
                const telemetry = JSON.parse(stdout.trim());
                resolve(telemetry);
            } catch (parseError) {
                console.error("Failed to parse engine output:", stdout);
                reject(new Error("C++ Engine returned corrupted telemetry data."));
            }
        });
    });
};