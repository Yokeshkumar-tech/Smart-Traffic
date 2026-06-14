/**
 * eta.service.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles all geospatial math for the Smart Traffic System.
 *
 * Responsibilities:
 *   • Haversine distance calculation (lat/lng → meters)
 *   • Dynamic ETA computation from speed + distance
 *   • Nearby signal detection along route
 *   • ETA formatting utilities
 */

const EARTH_RADIUS_M = 6371000; // Earth's radius in meters

// ─── Core Haversine Formula ───────────────────────────────────────────────────

/**
 * Calculate the great-circle distance between two GPS coordinates.
 * Uses the Haversine formula — accurate within ±0.5% for short distances.
 *
 * @param {number} lat1 - Origin latitude  (degrees)
 * @param {number} lng1 - Origin longitude (degrees)
 * @param {number} lat2 - Destination latitude  (degrees)
 * @param {number} lng2 - Destination longitude (degrees)
 * @returns {number} Distance in meters
 */
const haversineDistance = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_M * c;
};

// ─── ETA Calculation ──────────────────────────────────────────────────────────

/**
 * Calculate ETA in seconds from current GPS position to destination.
 *
 * Strategy:
 *   1. Use current speed if available and meaningful (>5 km/h)
 *   2. Fall back to vehicle-type average speed
 *   3. Apply a route complexity multiplier (straight-line underestimates real routes)
 *
 * @param {number} currentLat
 * @param {number} currentLng
 * @param {number} destLat
 * @param {number} destLng
 * @param {number} speedKmh       - Current vehicle speed (km/h), 0 if unknown
 * @param {string} vehicleType    - 'ambulance' | 'fire' | 'police'
 * @returns {{ etaSeconds: number, distanceMeters: number, speedUsed: number }}
 */
const calculateETA = (currentLat, currentLng, destLat, destLng, speedKmh = 0, vehicleType = 'ambulance') => {
  const distanceMeters = haversineDistance(currentLat, currentLng, destLat, destLng);

  // Route complexity: straight-line * 1.3 approximates real road distance
  const effectiveDistanceMeters = distanceMeters * 1.3;

  // Determine effective speed
  const FALLBACK_SPEEDS = {
    ambulance: 60, // km/h average urban emergency speed
    fire:      55,
    police:    70,
  };

  const MIN_MEANINGFUL_SPEED = 5; // km/h — ignore near-zero GPS speed readings
  const effectiveSpeedKmh =
    speedKmh > MIN_MEANINGFUL_SPEED ? speedKmh : (FALLBACK_SPEEDS[vehicleType] || 60);

  // Convert km/h → m/s
  const effectiveSpeedMs = (effectiveSpeedKmh * 1000) / 3600;

  // ETA = distance / speed
  const etaSeconds = Math.ceil(effectiveDistanceMeters / effectiveSpeedMs);

  return {
    etaSeconds,
    distanceMeters: Math.round(distanceMeters),
    effectiveDistanceMeters: Math.round(effectiveDistanceMeters),
    speedUsed: Math.round(effectiveSpeedKmh),
  };
};

// ─── Signal Proximity Check ───────────────────────────────────────────────────

/**
 * Find all traffic signals that are:
 *  1. Within the trigger radius of the vehicle
 *  2. Roughly "ahead" of the vehicle (in the direction of destination)
 *
 * @param {number} vehicleLat
 * @param {number} vehicleLng
 * @param {number} destLat
 * @param {number} destLng
 * @param {Array}  signals         - Array of TrafficSignal documents
 * @param {number} triggerRadiusM  - Override signals within this radius (meters)
 * @returns {Array} Matching signals sorted by distance ascending
 */
const findNearbySignals = (
  vehicleLat, vehicleLng,
  destLat, destLng,
  signals,
  triggerRadiusM = 500
) => {
  return signals
    .map((signal) => {
      const distanceToSignal = haversineDistance(
        vehicleLat, vehicleLng,
        signal.latitude, signal.longitude
      );

      const distanceSignalToDest = haversineDistance(
        signal.latitude, signal.longitude,
        destLat, destLng
      );

      const distanceVehicleToDest = haversineDistance(
        vehicleLat, vehicleLng,
        destLat, destLng
      );

      // Signal is "ahead" if it's closer to destination than vehicle is
      const isAhead = distanceSignalToDest < distanceVehicleToDest + 50; // 50m tolerance

      return {
        signal,
        distanceToSignal: Math.round(distanceToSignal),
        isAhead,
        inRange: distanceToSignal <= triggerRadiusM,
      };
    })
    .filter((s) => s.inRange && s.isAhead && s.signal.isActive)
    .sort((a, b) => a.distanceToSignal - b.distanceToSignal);
};

// ─── Bearing Calculation ──────────────────────────────────────────────────────

/**
 * Calculate compass bearing from point A to point B.
 * Used to determine if a signal is ahead of the vehicle.
 *
 * @returns {number} Bearing in degrees (0–360)
 */
const calculateBearing = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;

  const dLng = toRad(lng2 - lng1);
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);

  const y = Math.sin(dLng) * Math.cos(lat2Rad);
  const x =
    Math.cos(lat1Rad) * Math.sin(lat2Rad) -
    Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLng);

  return (toDeg(Math.atan2(y, x)) + 360) % 360;
};

// ─── Utility: Format ETA for display ─────────────────────────────────────────

/**
 * Format ETA seconds into human-readable string.
 * @param {number} seconds
 * @returns {string} e.g. "2m 30s", "45s", "12m"
 */
const formatETA = (seconds) => {
  if (!seconds || seconds <= 0) return 'Arrived';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
};

/**
 * Format distance in meters to human-readable string.
 * @param {number} meters
 * @returns {string} e.g. "250 m", "1.3 km"
 */
const formatDistance = (meters) => {
  if (!meters) return '0 m';
  return meters >= 1000
    ? `${(meters / 1000).toFixed(1)} km`
    : `${Math.round(meters)} m`;
};

// ─── Polyline Proximity ───────────────────────────────────────────────────────

/**
 * Minimum distance (meters) from a point to any segment of a polyline.
 *
 * Used to test whether a traffic signal sits on the REAL ROAD path returned
 * by ORS, rather than on a straight line between vehicle and destination.
 *
 * Algorithm per segment AB:
 *   1. Project point P onto line AB → clamped to [A, B]
 *   2. Haversine distance from P to that projected point
 *   3. Return the minimum across all segments
 *
 * @param {number}   pLat          Signal latitude
 * @param {number}   pLng          Signal longitude
 * @param {Array}    polyline      Array of { lat, lng } route points from ORS
 * @returns {number} Distance in metres (Infinity if polyline is empty)
 */
const distanceToPolyline = (pLat, pLng, polyline) => {
  if (!polyline || polyline.length === 0) return Infinity;
  if (polyline.length === 1) {
    return haversineDistance(pLat, pLng, polyline[0].lat, polyline[0].lng);
  }

  let minDist = Infinity;

  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];

    // Length of segment AB
    const abLen = haversineDistance(a.lat, a.lng, b.lat, b.lng);
    if (abLen === 0) {
      minDist = Math.min(minDist, haversineDistance(pLat, pLng, a.lat, a.lng));
      continue;
    }

    // Project P onto the line through A and B using dot product in flat coords.
    // For short distances (< 50 km) treating lat/lng as Cartesian is accurate enough.
    const ax = a.lng, ay = a.lat;
    const bx = b.lng, by = b.lat;
    const px = pLng,  py = pLat;

    const dx = bx - ax, dy = by - ay;
    // t = dot(AP, AB) / |AB|^2  — clamped to [0, 1] to stay on segment
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));

    // Closest point on segment
    const closestLat = ay + t * dy;
    const closestLng = ax + t * dx;

    const dist = haversineDistance(pLat, pLng, closestLat, closestLng);
    if (dist < minDist) minDist = dist;
  }

  return minDist;
};

// ─── Override Duration Calculator ────────────────────────────────────────────

/**
 * Calculate how long (seconds) to hold a signal GREEN.
 * Based on vehicle ETA to the signal + buffer.
 *
 * Rules:
 *   - Minimum hold: 10 seconds
 *   - Maximum hold: 60 seconds (fail-safe cap)
 *   - Buffer: +8 seconds after ETA (vehicle may slow down)
 *
 * @param {number} etaToSignalSeconds
 * @returns {number} Override duration in seconds
 */
const calculateOverrideDuration = (etaToSignalSeconds) => {
  const MIN_DURATION = 10;
  const MAX_DURATION = 60;
  const BUFFER = 8;

  return Math.min(
    MAX_DURATION,
    Math.max(MIN_DURATION, etaToSignalSeconds + BUFFER)
  );
};

module.exports = {
  haversineDistance,
  calculateETA,
  findNearbySignals,
  calculateBearing,
  distanceToPolyline,
  formatETA,
  formatDistance,
  calculateOverrideDuration,
};
