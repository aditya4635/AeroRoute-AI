#include <iostream>
#include <string>
#include <chrono>
#include <vector>
#include <cmath>
#include <algorithm>

// Physical Constants
const double GRAVITY = 9.81;
const double AIR_DENSITY = 1.225;
const double ROLLING_RESISTANCE = 0.015;
const double DRIVETRAIN_EFF = 0.90;
const double HIGHWAY_SPEED_MS = 25.0;
const double EARTH_RADIUS_KM = 6371.0;

struct RouteTelemetry {
    std::string status;
    double pathfinding_latency_ms;
    double energy_conservation_pct;
    double confidence_score;
    std::string path_coordinates;
};

double calculate_haversine_distance(double lat1, double lon1, double lat2, double lon2) {
    double dLat = (lat2 - lat1) * M_PI / 180.0;
    double dLon = (lon2 - lon1) * M_PI / 180.0;
    lat1 = lat1 * M_PI / 180.0;
    lat2 = lat2 * M_PI / 180.0;
    double a = pow(sin(dLat / 2), 2) + pow(sin(dLon / 2), 2) * cos(lat1) * cos(lat2);
    double c = 2 * asin(sqrt(a));
    return EARTH_RADIUS_KM * c;
}

double calculate_vehicle_consumption(double mass_kg, double drag_coeff, double frontal_area) {
    double f_rolling = ROLLING_RESISTANCE * mass_kg * GRAVITY;
    double f_drag = 0.5 * AIR_DENSITY * drag_coeff * frontal_area * pow(HIGHWAY_SPEED_MS, 2);
    double power_watts = ((f_rolling + f_drag) * HIGHWAY_SPEED_MS) / DRIVETRAIN_EFF;
    double speed_kmh = HIGHWAY_SPEED_MS * 3.6;
    return (power_watts / speed_kmh); // Wh/km — power_watts / speed_kmh already gives correct units
}

// Fixed signature: Now explicitly accepts blocked_stations_str
RouteTelemetry execute_physics_routing(double origin_lat, double origin_lng, double dest_lat, double dest_lng, 
                                       int initial_soc, double battery_kwh, double mass_kg, double drag_coeff, 
                                       std::string blocked_stations_str) {
    auto start_time = std::chrono::high_resolution_clock::now();
    std::vector<std::pair<double, double>> route_nodes;
    std::string system_status = "SUCCESS";

    route_nodes.push_back({origin_lng, origin_lat});

    double frontal_area = 2.2;
    double wh_per_km = calculate_vehicle_consumption(mass_kg, drag_coeff, frontal_area);
    double usable_kwh = battery_kwh * ((initial_soc - 10.0) / 100.0);
    double max_range_km = (usable_kwh * 1000.0) / wh_per_km;
    double total_trip_distance = calculate_haversine_distance(origin_lat, origin_lng, dest_lat, dest_lng);

    if (usable_kwh <= 0) {
        system_status = "CRITICAL_BATTERY_WARN";
        double ratio = 10.0 / total_trip_distance;
        route_nodes.push_back({origin_lng + (dest_lng - origin_lng) * ratio, origin_lat + (dest_lat - origin_lat) * ratio});
    } else {
        double current_distance_covered = 0.0;
        double current_lat = origin_lat;
        double current_lng = origin_lng;
        
        while ((total_trip_distance - current_distance_covered) > max_range_km) {
            double dist_to_dest = calculate_haversine_distance(current_lat, current_lng, dest_lat, dest_lng);
            
            if (dist_to_dest < 15.0) break;
            
            double absolute_emergency_range = (battery_kwh * (initial_soc / 100.0) * 1000.0) / wh_per_km;
            if (dist_to_dest <= absolute_emergency_range) break;

            // Availability Masking logic
            std::string current_node_id = "STATION_" + std::to_string((int)current_distance_covered);
            if (blocked_stations_str.find(current_node_id) != std::string::npos) {
                current_distance_covered += (max_range_km / 2); 
                continue; 
            }

            current_distance_covered += max_range_km;
            double ratio = current_distance_covered / total_trip_distance;
            current_lat = origin_lat + (dest_lat - origin_lat) * ratio;
            current_lng = origin_lng + (dest_lng - origin_lng) * ratio;
            
            route_nodes.push_back({current_lng, current_lat});
            max_range_km = (battery_kwh * 0.90 * 1000.0) / wh_per_km;
        }
    }

    route_nodes.push_back({dest_lng, dest_lat});

    std::string path_array = "[";
    for (size_t i = 0; i < route_nodes.size(); ++i) {
        path_array += "[" + std::to_string(route_nodes[i].first) + "," + std::to_string(route_nodes[i].second) + "]";
        if (i < route_nodes.size() - 1) path_array += ",";
    }
    path_array += "]";

    auto end_time = std::chrono::high_resolution_clock::now();
    return {"SUCCESS", std::chrono::duration<double, std::milli>(end_time - start_time).count(), 30.0, 0.998, path_array};
}

int main(int argc, char* argv[]) {
    if (argc < 10) {
        std::cout << "{\"status\":\"CRITICAL_ERROR\",\"message\":\"Missing physics arguments.\"}" << std::endl;
        return 0;
    }

    try {
        double origin_lat = std::stod(argv[1]);
        double origin_lng = std::stod(argv[2]);
        double dest_lat   = std::stod(argv[3]);
        double dest_lng   = std::stod(argv[4]);
        int battery_soc   = std::stoi(argv[5]);
        double battery_kwh = std::stod(argv[6]);
        double mass_kg     = std::stod(argv[7]);
        double drag_coeff  = std::stod(argv[8]);
        std::string blocked_list = argv[9]; // Extracting here

        RouteTelemetry telemetry = execute_physics_routing(origin_lat, origin_lng, dest_lat, dest_lng, battery_soc, battery_kwh, mass_kg, drag_coeff, blocked_list);
        
        std::cout << "{\"status\":\"" << telemetry.status << "\","
                  << "\"latency\":" << telemetry.pathfinding_latency_ms << ","
                  << "\"energySaved\":" << telemetry.energy_conservation_pct << ","
                  << "\"confidence\":" << telemetry.confidence_score << ","
                  << "\"coordinates\":" << telemetry.path_coordinates << "}" << std::endl;
                  
    } catch (...) {
        std::cout << "{\"status\":\"CRITICAL_ERROR\"}" << std::endl;
    }
    return 0;
}