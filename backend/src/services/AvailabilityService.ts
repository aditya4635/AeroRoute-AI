// /backend/src/services/AvailabilityService.ts

/**
 * Service to fetch real-time charging station status.
 * In production, this would query your live EV infrastructure database.
 */
export const getOccupiedStations = async (): Promise<string[]> => {
    // This returns the list of Station IDs that are currently offline or occupied.
    // The C++ engine will treat these IDs as "Blocked" nodes.
    return ["STATION_GOVINDPURI_01", "STATION_NIZAMUDDIN_05"];
};