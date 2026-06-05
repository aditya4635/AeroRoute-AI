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
        // In Docker: the binary is at ./core_engine (copied during build)
        // In local dev: the binary is at ../core-engine/core_engine.exe
        let enginePath = process.env.ENGINE_PATH 
            || path.join(process.cwd(), 'core_engine');
        
        if (!path.isAbsolute(enginePath)) {
            enginePath = path.resolve(process.cwd(), enginePath);
        }
        
        // Explicitly format the dynamic variables into a string array for the OS command line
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

        // Spawn the child process and execute the C++ mathematical core
        execFile(enginePath, args, (error, stdout, stderr) => {
            // Defense 1: Catch actual OS-level execution failures (e.g., file not found, permission denied)
            if (error && !stdout) {
                console.error("[AeroRoute API] Fatal Process Error:", error);
                if (stderr) console.error("[AeroRoute API] STDERR:", stderr);
                return reject(new Error("Failed to execute the C++ core engine."));
            }

            // Defense 2: Safely parse the JSON payload returned from the C++ standard output
            try {
                const telemetry = JSON.parse(stdout.trim());
                resolve(telemetry);
            } catch (parseError) {
                console.error("[AeroRoute API] JSON Parse Error. Raw C++ Output:", stdout);
                reject(new Error("C++ Engine returned corrupted telemetry data."));
            }
        });
    });
};