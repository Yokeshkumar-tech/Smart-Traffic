/**
 * congestion.service.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Estimates real-time congestion at traffic signals ahead of the vehicle.
 *
 * BEFORE: Used Google Roads API + Google Distance Matrix API (needs Google key)
 * NOW:    Uses ORS Matrix API — same key already used for routing in driver app
 *
 * ORS Matrix API:
 *   POST https://api.openrouteservice.org/v2/matrix/driving-car
 *   Sends: vehicle position + signal positions
 *   Returns: real travel durations in seconds for each destination
 *
 * What we derive:
 *   congestionRatio  → compare ORS duration vs straight-line estimate
 *   congestionLevel  → Free / Light / Moderate / Heavy
 *   extraBuffer      → extra seconds to hold signal GREEN for heavy traffic
 */

const axios = require('axios');

const ORS_API_KEY = process.env.ORS_API_KEY || '';

// Congestion thresholds — ratio of actual travel time vs ideal travel time
// ratio < 1 means traffic is slow (actual > ideal), ratio ~1 means free flow
const CONGESTION_LEVELS = {
  FREE:     { maxSlowdown: 1.2, label: 'Free',     color: '#2ECC71', extraBuffer: 0  },
  LIGHT:    { maxSlowdown: 1.6, label: 'Light',    color: '#F0A500', extraBuffer: 8  },
  MODERATE: { maxSlowdown: 2.2, label: 'Moderate', color: '#FF6B35', extraBuffer: 18 },
  HEAVY:    { maxSlowdown: 99,  label: 'Heavy',    color: '#E63946', extraBuffer: 30 },
};

// Cache to avoid hitting ORS on every GPS ping (30s TTL)
// Key: `${vehicleLat.toFixed(3)},${vehicleLng.toFixed(3)}` → { data, expiresAt }
const congestionCache = new Map();
const CACHE_TTL_MS = 30000;

/**
 * Get congestion levels for ALL signals on a route in one ORS Matrix call.
 * ORS Matrix: one origin (vehicle), many destinations (signals).
 *
 * @param {number} vehicleLat
 * @param {number} vehicleLng
 * @param {Array}  signals  — [{ signalId, latitude, longitude }]
 * @returns {Map} signalId → { congestionLevel, extraBuffer, slowdownFactor, ... }
 */
const getBatchCongestion = async (vehicleLat, vehicleLng, signals, sessionId = 'default') => {
  const result = new Map();
  if (!signals.length) return result;

  // No ORS key — fall back to default (light congestion assumption)
  if (!ORS_API_KEY) {
    signals.forEach(s => result.set(s.signalId, getDefaultCongestion()));
    return result;
  }

  // Cache check — keyed on session + vehicle position (rounded to ~111m grid).
  // Per-session key prevents two concurrent vehicles near the same location
  // from sharing each other's congestion readings and getting wrong hold durations.
  const cacheKey = `${sessionId}:${vehicleLat.toFixed(3)},${vehicleLng.toFixed(3)}`;
  const cached = congestionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    // Re-use cached result for all signals
    signals.forEach(s => result.set(s.signalId, cached.data));
    return result;
  }

  try {
    // ORS Matrix API — one origin, N destinations
    // Coordinates format: [lng, lat] (GeoJSON order)
    const locations = [
      [vehicleLng, vehicleLat],                              // index 0 = vehicle (source)
      ...signals.map(s => [s.longitude, s.latitude]),        // index 1..N = signals (destinations)
    ];

    const sources      = [0];                               // vehicle is the only source
    const destinations = signals.map((_, i) => i + 1);     // all signals are destinations

    const response = await axios.post(
      'https://api.openrouteservice.org/v2/matrix/driving-car',
      { locations, sources, destinations, metrics: ['duration'] },
      {
        headers: {
          'Authorization': ORS_API_KEY,
          'Content-Type': 'application/json',
        },
        timeout: 4000,
      }
    );

    // ORS returns: { durations: [[d0, d1, d2, ...]] }
    // durations[0][i] = travel time in seconds from vehicle to signal i
    const durations = response.data?.durations?.[0] || [];

    signals.forEach((signal, i) => {
      const actualSeconds = durations[i];
      if (!actualSeconds || actualSeconds <= 0) {
        result.set(signal.signalId, getDefaultCongestion());
        return;
      }

      // Ideal travel time = straight-line distance / free-flow speed (50 km/h = 13.9 m/s)
      const distM = haversineMeters(vehicleLat, vehicleLng, signal.latitude, signal.longitude);
      const idealSeconds = distM / 13.9;

      // slowdownFactor: 1.0 = free flow, 2.0 = twice as slow as ideal
      const slowdownFactor = idealSeconds > 0
        ? parseFloat((actualSeconds / idealSeconds).toFixed(2))
        : 1.0;

      const level = getCongestionLevel(slowdownFactor);

      result.set(signal.signalId, {
        congestionLevel:  level.label,
        congestionColor:  level.color,
        extraBuffer:      level.extraBuffer,
        slowdownFactor,
        delaySeconds:     Math.max(0, Math.round(actualSeconds - idealSeconds)),
        actualSeconds:    Math.round(actualSeconds),
        idealSeconds:     Math.round(idealSeconds),
      });
    });

    // Cache the congestion level for this vehicle position
    const firstResult = result.values().next().value || getDefaultCongestion();
    congestionCache.set(cacheKey, { data: firstResult, expiresAt: Date.now() + CACHE_TTL_MS });

  } catch (err) {
    // Never crash the signal override system because congestion fetch failed
    console.warn(`ORS Matrix congestion failed: ${err.message} — using default`);
    signals.forEach(s => result.set(s.signalId, getDefaultCongestion()));
  }

  return result;
};

/**
 * Get congestion at a single signal location.
 * Used when only one signal needs to be checked.
 */
const getCongestionAtSignal = async (signalLat, signalLng) => {
  const fakeSignal = { signalId: 'single', latitude: signalLat, longitude: signalLng };
  const map = await getBatchCongestion(signalLat - 0.005, signalLng, [fakeSignal]);
  return map.get('single') || getDefaultCongestion();
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const getCongestionLevel = (slowdownFactor) => {
  if (slowdownFactor <= CONGESTION_LEVELS.FREE.maxSlowdown)     return CONGESTION_LEVELS.FREE;
  if (slowdownFactor <= CONGESTION_LEVELS.LIGHT.maxSlowdown)    return CONGESTION_LEVELS.LIGHT;
  if (slowdownFactor <= CONGESTION_LEVELS.MODERATE.maxSlowdown) return CONGESTION_LEVELS.MODERATE;
  return CONGESTION_LEVELS.HEAVY;
};

// Haversine (inline — avoids circular dep with eta.service)
const haversineMeters = (lat1, lng1, lat2, lng2) => {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat/2)**2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
};

// Fallback when ORS unavailable — assume light congestion (safe conservative estimate)
const getDefaultCongestion = () => ({
  congestionLevel: 'Light',
  congestionColor: '#F0A500',
  extraBuffer:     8,
  slowdownFactor:  1.3,
  delaySeconds:    0,
  actualSeconds:   30,
  idealSeconds:    25,
});

module.exports = { getCongestionAtSignal, getBatchCongestion, getDefaultCongestion };
