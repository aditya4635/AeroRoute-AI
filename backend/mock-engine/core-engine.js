// core-engine.js
// Mock script simulating the C++ Engine

const fs = require('fs');

// Read payload from stdin
let inputData = '';

process.stdin.on('data', chunk => {
  inputData += chunk.toString();
});

process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(inputData);

    // Simulate 45ms processing delay
    setTimeout(() => {
      
      // Calculate a dummy distance (simplified for the mock)
      const latDiff = Math.abs(payload.start.latitude - payload.destination.latitude);
      const lngDiff = Math.abs(payload.start.longitude - payload.destination.longitude);
      const mockDistanceKm = (latDiff + lngDiff) * 111; // rough approximation
      
      const mockEnergyConsumed = mockDistanceKm * 0.15; // 0.15 kWh per km
      const mockExecutionTime = 45 + Math.random() * 5; // 45-50ms

      const result = {
        route: [
          payload.start,
          {
            latitude: (payload.start.latitude + payload.destination.latitude) / 2,
            longitude: (payload.start.longitude + payload.destination.longitude) / 2,
            elevationMeters: 50,
          },
          payload.destination
        ],
        executionTimeMs: mockExecutionTime,
        energyConsumedKWh: mockEnergyConsumed,
        confidenceScore: 0.94 // 94% confidence
      };

      // Output to stdout as expected by the bridge
      process.stdout.write(JSON.stringify(result));
      process.exit(0);

    }, 45); // 45ms delay

  } catch (err) {
    process.stderr.write('Mock Engine Error: Failed to parse input JSON.');
    process.exit(1);
  }
});
