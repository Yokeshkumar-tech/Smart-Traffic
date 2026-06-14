/**
 * corridor.service.js
 * ─────────────────────────────────────────────────────────────────────────────
 * HACKATHON DIFFERENTIATOR #1: Corridor Pre-Clearing
 *
 * Problem with naive approach: Override only the nearest signal (200m).
 * By the time you clear signal 1, signal 2 is red again. Vehicle stops.
 *
 * Our approach: Project the vehicle's route forward and pre-clear the next
 * N signals simultaneously, timed so each turns GREEN exactly as the vehicle
 * arrives — creating a GREEN WAVE corridor through the city.
 *
 * Also handles: Conflict resolution when 2 emergency vehicles compete for
 * the same signal. Priority: ambulance > fire > police, then ETA.
 */

const axios = require('axios');
const { calculateETA, calculateOverrideDuration, haversineDistance, calculateBearing, distanceToPolyline } = require('./eta.service');
const { getBatchCongestion } = require('./congestion.service');
const { overrideSignal, revertSignal, forceRedSignal } = require('./mqtt.service');
const { emitToAll } = require('../socket/socket');

const ORS_API_KEY   = process.env.ORS_API_KEY || '';
const ORS_DIRECTIONS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car/geojson';

// Cache ORS routes per session so we don't call ORS on every GPS ping (ORS free tier = 40 req/min)
// Key: sessionId → { polyline: [{lat,lng},...], fetchedAt: ms, vehicleLat, vehicleLng }
// We re-fetch only when the vehicle has moved > REROUTE_THRESHOLD_M from the last fetch point.
const routeCache   = new Map(); // sessionId → { polyline, fetchedAt, vehicleLat, vehicleLng }
const REROUTE_THRESHOLD_M = 50;  // metres the vehicle must move before re-fetching route (reduced from 150m)
const ROUTE_CACHE_MAX_AGE = 120000; // 2 minutes — always refresh after this regardless

/**
 * Fetch the real road polyline from ORS Directions API.
 * Returns an array of { lat, lng } objects, or null on failure.
 * Falls back to a two-point straight line if ORS is unavailable.
 */
const fetchORSPolyline = async (vehicleLat, vehicleLng, session) => {
  const sessionId = session?._id?.toString();
  
  // Check route cache first (only if we have a real session ID)
  if (sessionId) {
    const cached = routeCache.get(sessionId);
    if (cached) {
      const age  = Date.now() - cached.fetchedAt;
      const moved = haversineDistance(vehicleLat, vehicleLng, cached.vehicleLat, cached.vehicleLng);
      if (age < ROUTE_CACHE_MAX_AGE && moved < REROUTE_THRESHOLD_M) {
        return { polyline: cached.polyline, altPolylines: cached.altPolylines || [] };
      }
    }
  }

  let coords = [];
  let isPhase2 = session.currentPhase === 2;

  if (session.patientLat && session.patientLng && session.hospitalLat && session.hospitalLng) {
    if (isPhase2) {
      coords = [
        [vehicleLng, vehicleLat],
        [session.hospitalLng, session.hospitalLat]
      ];
    } else {
      coords = [
        [vehicleLng, vehicleLat],
        [session.patientLng, session.patientLat],
        [session.hospitalLng, session.hospitalLat]
      ];
    }
  } else {
    coords = [
      [vehicleLng, vehicleLat],
      [session.destinationLng || session.hospitalLng, session.destinationLat || session.hospitalLat]
    ];
  }

  if (!coords[1][0]) return { polyline: [], phase1Polyline: [], phase2Polyline: [] }; // Safety check
  const destLat = coords[coords.length - 1][1];
  const destLng = coords[coords.length - 1][0];

  // No ORS key — fall back to straight line
  if (!ORS_API_KEY) {
    const straightLine = coords.map(([lng, lat]) => ({ lat, lng }));
    if (sessionId) {
      routeCache.set(sessionId, { polyline: straightLine, altPolylines: [], fetchedAt: Date.now(), vehicleLat, vehicleLng });
    }
    return { polyline: straightLine, altPolylines: [] };
  }

  try {
    const res = await axios.post(
      ORS_DIRECTIONS_URL,
      { coordinates: coords },
      {
        headers: { 'Authorization': ORS_API_KEY, 'Content-Type': 'application/json' },
        timeout: 5000,
      }
    );

    const features = res.data?.features;
    if (!features?.length) throw new Error('ORS returned no coordinates');

    // Parse primary feature
    let polyline = [];
    let phase1Polyline = [];
    let phase2Polyline = [];

    // If it's Phase 1 of a two-stage route, ORS returns a single feature with waypoints.
    // We can split it based on the waypoint indices if ORS returns them, or just use the whole polyline for simplicity
    // Actually, ORS driving-car returns the full path. Let's just return it as routePolyline.
    // To properly split Phase 1 and Phase 2, we can just let routePolyline be the full path.
    polyline = features[0].geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));

    // For visualization in the admin dashboard
    if (session.patientLat && session.hospitalLat) {
      if (isPhase2) {
        phase2Polyline = polyline;
      } else {
        // We'll just pass the polyline to the frontend and let it split it if needed,
        // or we make two separate API calls. Making two API calls is cleaner for drawing distinct colored lines.
      }
    }

    const altPolylines = [];
    
    if (sessionId) {
      routeCache.set(sessionId, { polyline, altPolylines, phase1Polyline, phase2Polyline, fetchedAt: Date.now(), vehicleLat, vehicleLng });
    }
    return { polyline, altPolylines, phase1Polyline, phase2Polyline };

  } catch (err) {
    console.warn(`ORS Directions failed (${err.message}) — using fallback`);
    const straightLine = coords.map(([lng, lat]) => ({ lat, lng }));
    if (sessionId) {
      routeCache.set(sessionId, { polyline: straightLine, altPolylines: [], fetchedAt: Date.now(), vehicleLat, vehicleLng });
    }
    return { polyline: straightLine, altPolylines: [] };
  }
};

/**
 * Remove route cache entry when session ends.
 */
const clearRouteCache = (sessionId) => routeCache.delete(sessionId);

// How many signals ahead to pre-clear
const CORRIDOR_WIDTH_M     = 80;   // meters either side of straight-line route
const MAX_CORRIDOR_DISTANCE_M = 500; // Only pre-clear signals within 500m ahead (STRICT SAFETY)
// Stagger delay between consecutive signal overrides (ms)
const SIGNAL_STAGGER_MS    = 0;    // simultaneous — ESP32 holds for calculated duration

// Priority order for conflict resolution
const VEHICLE_PRIORITY = { ambulance: 3, fire: 2, police: 1 };

// Active corridor registry: signalId → { sessionId, vehicleType, etaSeconds, expiresAt }
const corridorRegistry = new Map();

/**
 * Project route from vehicle to destination and pre-clear signals along it.
 *
 * @param {object} params
 * @param {string} params.sessionId
 * @param {number} params.lat           vehicle lat
 * @param {number} params.lng           vehicle lng
 * @param {number} params.destLat
 * @param {number} params.destLng
 * @param {number} params.speedKmh
 * @param {string} params.vehicleType
 * @param {string} params.driverId
 * @param {Array}  params.allSignals    all active TrafficSignal documents
 * @returns {Array} signals that were pre-cleared
 */
const buildGreenWaveCorridor = async ({
  sessionId, lat, lng, destLat, destLng,
  speedKmh, vehicleType, driverId, allSignals, session
}) => {
  // ── Fetch real road polyline from ORS (cached per session) ─────────────────
  const { polyline: routePolyline, altPolylines } = await fetchORSPolyline(lat, lng, session);
  console.log(`🗺️  corridor [${sessionId.toString().slice(-6)}] polyline:${routePolyline?.length??0}pts | vehicle:(${lat.toFixed(5)},${lng.toFixed(5)}) → dest:(${destLat.toFixed(5)},${destLng.toFixed(5)}) | signals in DB:${allSignals.length}`);

  // Find all signals on the projected route
  const routeSignals = findSignalsOnRoute(
    lat, lng, destLat, destLng, allSignals, routePolyline
  );

  // Take only signals within MAX_CORRIDOR_DISTANCE_M and limit to next 3
  const targetSignals = routeSignals
    .filter(s => s.distanceToSignal <= MAX_CORRIDOR_DISTANCE_M)
    .slice(0, 3);
  const cleared = [];

  // Fetch real-time congestion for all corridor signals in one API call
  const congestionMap = await getBatchCongestion(lat, lng, targetSignals.map(s => s.signal), sessionId);

  for (const { signal, distanceToSignal } of targetSignals) {
    const congestion = congestionMap.get(signal.signalId) || {};
    // Calculate ETA to THIS specific signal
    const { etaSeconds: etaToSignal } = calculateETA(
      lat, lng,
      signal.latitude, signal.longitude,
      speedKmh, vehicleType
    );

    // ── Conflict resolution ──────────────────────────────────────────────────
    const existing = corridorRegistry.get(signal.signalId);
    if (existing && existing.sessionId !== sessionId) {
      const myPriority   = VEHICLE_PRIORITY[vehicleType]   || 0;
      const theirPriority= VEHICLE_PRIORITY[existing.vehicleType] || 0;

      if (theirPriority > myPriority) {
        // Yield to higher-priority vehicle
        console.log(`⚖️  Signal ${signal.signalId}: yielding to ${existing.vehicleType} (higher priority)`);
        emitToAll('signal:conflict', {
          signalId:       signal.signalId,
          yieldingSession: sessionId,
          yieldingType:   vehicleType,
          holdingSession: existing.sessionId,
          holdingType:    existing.vehicleType,
          message: `${vehicleType} yielding to ${existing.vehicleType} at ${signal.name || signal.signalId}`,
        });
        continue;
      } else if (myPriority > theirPriority || etaToSignal < existing.etaSeconds) {
        // We have priority or arrive sooner — override their override
        console.log(`⚖️  Signal ${signal.signalId}: ${vehicleType} overriding ${existing.vehicleType} (priority/ETA)`);
        emitToAll('signal:conflict', {
          signalId:        signal.signalId,
          overridingSession: sessionId,
          overridingType:  vehicleType,
          preemptedSession: existing.sessionId,
          preemptedType:   existing.vehicleType,
          message: `${vehicleType} pre-empting ${existing.vehicleType} at ${signal.name || signal.signalId}`,
        });
      }
    }

    // Calculate hold duration using real traffic congestion
    // Heavy congestion = vehicle takes longer to clear intersection
    const baseHold    = calculateOverrideDuration(etaToSignal);
    const holdDuration= Math.min(60, baseHold + (congestion.extraBuffer || 8));

    // Register in corridor
    corridorRegistry.set(signal.signalId, {
      sessionId,
      vehicleType,
      etaSeconds:  etaToSignal,
      destLat:     destLat,
      destLng:     destLng,
      expiresAt:   Date.now() + holdDuration * 1000,
    });

    // Publish override
    const triggered = await overrideSignal({
      signalId:   signal.signalId,
      mqttTopic:  signal.mqttTopic,
      etaSeconds: etaToSignal,
      sessionId,
      driverId,
    });

    if (triggered) {
      cleared.push({
        signalId:         signal.signalId,
        name:             signal.name || signal.signalId,
        distanceM:        Math.round(distanceToSignal),
        etaSeconds:       Math.round(etaToSignal),
        holdDuration,
        congestionLevel:  congestion.congestionLevel  || 'Unknown',
        congestionColor:  congestion.congestionColor  || '#8a9bb0',
        slowdownFactor:   congestion.slowdownFactor   || 1.0,
        delaySeconds:     congestion.delaySeconds     || 0,
      });
    }
  }

  if (cleared.length > 0) {
    console.log(`🌊 GREEN WAVE: cleared ${cleared.length} signals for ${vehicleType} session ${sessionId}`);

    // ── Force crossing signals to RED ──────────────────────────────────────
    // For every signal we turned GREEN, find signals at the same junction
    // that face the CROSSING direction (perpendicular to vehicle travel).
    // Those must be held RED for the full hold duration so cross-traffic
    // does not conflict with the emergency vehicle.
    await forceCrossingSignalsRed({
      vehicleLat: lat, vehicleLng: lng,
      destLat, destLng,
      greenSignals: cleared,
      allSignals,
      routePolyline,
      sessionId, driverId,
    });

    emitToAll('corridor:cleared', {
      sessionId,
      vehicleType,
      signalsCleared: cleared,
      corridorDepth:  cleared.length,
      // Send polyline so admin dashboard renders the real road path
      // without needing its own ORS API call
      routePolyline,
      altPolylines,
      message: `Green wave: ${cleared.length} signal${cleared.length > 1 ? 's' : ''} pre-cleared`,
    });
  }

  return cleared;
};

/**
 * Find signals that lie on the REAL ROAD route from vehicle to destination.
 *
 * TWO-STAGE FILTER:
 *
 * Stage 1 — Polyline proximity (replaces straight-line perpendicular distance):
 *   Measure each signal's distance to the nearest segment of the ORS road polyline.
 *   Only signals within CORRIDOR_WIDTH_M (40m) of the actual road path are candidates.
 *   This correctly handles curved roads where signals are far from the straight line.
 *
 * Stage 2 — Bearing alignment (unchanged from previous version):
 *   If the signal has a facingBearing, only include it when aligned with the
 *   vehicle's travel direction (±45°). This distinguishes the NH48 signal from
 *   the Poonamallee–Avad Road signal at the same junction.
 *
 * @param {number} vehicleLat
 * @param {number} vehicleLng
 * @param {number} destLat
 * @param {number} destLng
 * @param {Array}  signals       TrafficSignal documents
 * @param {Array}  routePolyline Array of { lat, lng } from ORS Directions API
 */
const CORRIDOR_WIDTH_POLYLINE_M = 80;   // Balanced at 80m to avoid parallel roads while catching offsets
const BEARING_ALIGN_THRESHOLD   = 60;   // degrees — ±60° catch curved roads but skip cross-traffic

const findSignalsOnRoute = (vehicleLat, vehicleLng, destLat, destLng, signals, routePolyline) => {
  const vehicleToDest = haversineDistance(vehicleLat, vehicleLng, destLat, destLng);
  const travelBearing = calculateBearing(vehicleLat, vehicleLng, destLat, destLng);

  // Determine which polyline to use for proximity:
  // If we have a real ORS polyline (>2 points), use distanceToPolyline.
  // If only a 2-point straight line (ORS fallback), use legacy perpendicularDistance.
  const usePolyline = routePolyline && routePolyline.length > 2;

  const threshold = usePolyline ? CORRIDOR_WIDTH_POLYLINE_M : CORRIDOR_WIDTH_M;

  const mapped = signals.map(signal => {
      const distToSignal   = haversineDistance(vehicleLat, vehicleLng, signal.latitude, signal.longitude);
      const distSignalDest = haversineDistance(signal.latitude, signal.longitude, destLat, destLng);

      // Relaxed "ahead" check: Signal is ahead if it's closer to destination than we are, 
      // OR we are within 100m of it (to handle the junction itself safely).
      const isAhead = (distSignalDest < vehicleToDest + 100) || (distToSignal < 50);

      let roadDist;
      if (usePolyline) {
        roadDist = distanceToPolyline(signal.latitude, signal.longitude, routePolyline);
      } else {
        roadDist = perpendicularDistance(
          signal.latitude, signal.longitude,
          vehicleLat, vehicleLng,
          destLat, destLng
        );
      }
      const onRoad = roadDist <= threshold;

      let alignedWithPath = true;
      let angleDiff = null;
      if (signal.facingBearing != null) {
        angleDiff = angularDifference(travelBearing, signal.facingBearing);
        alignedWithPath = angleDiff <= BEARING_ALIGN_THRESHOLD || angleDiff >= (180 - BEARING_ALIGN_THRESHOLD);
      }

      // ── Debug log — printed once per signal per evaluation ────────────────
      // ── Proximity Override ────────────────────────────────────────────────
      // If we are extremely close to a signal (<80m), we should trigger it 
      // even if the map data (roadDist) is slightly misaligned.
      const isVeryClose = distToSignal < 80;

      // ── Deadzone Override ──────────────────────────────────────────────────
      // If we are right under the light (<40m), ignore the bearing check.
      // At this range, GPS noise might make the bearing look wonky.
      const forceAlign = distToSignal < 40;

      const pass = isAhead && (onRoad || isVeryClose) && signal.isActive && (alignedWithPath || forceAlign);
      console.log(
        `🔍 ${signal.signalId} | dist:${Math.round(distToSignal)}m | roadDist:${Math.round(roadDist)}m/${threshold}m(${usePolyline?'poly':'line'}) | ahead:${isAhead} | onRoad:${onRoad} | bearing:${signal.facingBearing??'null'} travelBearing:${Math.round(travelBearing)}° angleDiff:${angleDiff!==null?Math.round(angleDiff)+'°':'n/a'} aligned:${alignedWithPath} | active:${signal.isActive} → ${pass?'✅ GREEN':'❌ skip'}`
      );

      return {
        signal,
        distanceToSignal: distToSignal,
        roadDist,
        isAhead,
        onRoad,
        alignedWithPath,
      };
  });

  return mapped
    .filter(s => s.isAhead && s.onRoad && s.signal.isActive && s.alignedWithPath)
    .sort((a, b) => a.distanceToSignal - b.distanceToSignal);
};

/**
 * Perpendicular distance from point P to line AB (in meters).
 * Used to determine if a signal is within the route corridor.
 */
const perpendicularDistance = (pLat, pLng, aLat, aLng, bLat, bLng) => {
  const ab = haversineDistance(aLat, aLng, bLat, bLng);
  if (ab === 0) return haversineDistance(pLat, pLng, aLat, aLng);

  const ap = haversineDistance(aLat, aLng, pLat, pLng);
  const bp = haversineDistance(bLat, bLng, pLat, pLng);

  // Heron's formula for triangle area
  const s = (ab + ap + bp) / 2;
  const area = Math.sqrt(Math.max(0, s * (s - ab) * (s - ap) * (s - bp)));

  return (2 * area) / ab;
};

/**
 * For every signal turned GREEN, find signals at the same physical junction
 * that face a crossing direction and force them to RED_OVERRIDE.
 *
 * A "crossing signal" is one that:
 *   1. Is within JUNCTION_RADIUS_M of a GREEN signal (same junction)
 *   2. Its bearing from the junction differs by 60–120° from the vehicle's
 *      travel bearing (i.e. it serves the crossing road, not our path)
 *   3. Is NOT one of the signals we already turned GREEN
 *
 * This prevents the scenario in the screenshot where both the route signal
 * AND the perpendicular crossing signal both go green simultaneously.
 */
const JUNCTION_RADIUS_M = 60; // signals within 60m are at the same junction
const CROSS_ANGLE_MIN   = 60; // degrees — minimum angle to be "crossing"
const CROSS_ANGLE_MAX   = 120; // degrees — maximum angle to be "crossing"

const forceCrossingSignalsRed = async ({
  vehicleLat, vehicleLng, destLat, destLng,
  greenSignals, allSignals, routePolyline,
  sessionId, driverId,
}) => {
  const travelBearing = calculateBearing(vehicleLat, vehicleLng, destLat, destLng);
  const greenIds      = new Set(greenSignals.map(s => s.signalId));
  const maxHold       = greenSignals.reduce((m, s) => Math.max(m, s.holdDuration || 30), 30);
  const usePolyline   = routePolyline && routePolyline.length > 2;

  // A signal is a "cross signal" if it satisfies ALL of:
  //   1. Not already turned GREEN
  //   2. Near the junction (within CROSS_SEARCH_RADIUS_M of the route)
  //   3a. Has facingBearing AND that bearing is perpendicular (>45°) to travel  ← preferred
  //   3b. OR no facingBearing but physically within JUNCTION_RADIUS_M of a GREEN signal ← fallback

  const CROSS_SEARCH_RADIUS_M = 300; // how close to the road a signal must be to be considered

  const crossSignals = allSignals.filter(s => {
    if (greenIds.has(s.signalId)) return false;
    if (!s.isActive)              return false;

    // Check if signal is near the route at all
    let nearRoute;
    if (usePolyline) {
      nearRoute = distanceToPolyline(s.latitude, s.longitude, routePolyline) <= CROSS_SEARCH_RADIUS_M;
    } else {
      const pDist = perpendicularDistance(s.latitude, s.longitude, vehicleLat, vehicleLng, destLat, destLng);
      nearRoute = pDist <= CROSS_SEARCH_RADIUS_M;
    }

    // Also check the signal is ahead (not behind the vehicle)
    const vehToDest  = haversineDistance(vehicleLat, vehicleLng, destLat, destLng);
    const distToDest = haversineDistance(s.latitude, s.longitude, destLat, destLng);
    const isAhead    = distToDest < vehToDest + 30;

    if (!nearRoute || !isAhead) return false;

    if (s.facingBearing != null) {
      // Method A: reliable bearing check — is this signal perpendicular to travel?
      const angleDiff = angularDifference(travelBearing, s.facingBearing);
      return angleDiff > BEARING_ALIGN_THRESHOLD && angleDiff < (180 - BEARING_ALIGN_THRESHOLD); // Crossing road
    } else {
      // Method B: fallback — same junction as a GREEN signal?
      for (const greenSig of greenSignals) {
        const greenDoc = allSignals.find(g => g.signalId === greenSig.signalId);
        if (!greenDoc) continue;
        const dist = haversineDistance(greenDoc.latitude, greenDoc.longitude, s.latitude, s.longitude);
        if (dist <= JUNCTION_RADIUS_M) {
          const peerBearing = calculateBearing(greenDoc.latitude, greenDoc.longitude, s.latitude, s.longitude);
          const angleDiff   = angularDifference(travelBearing, peerBearing);
          if (angleDiff >= CROSS_ANGLE_MIN && angleDiff <= CROSS_ANGLE_MAX) return true;
        }
      }
      return false;
    }
  });

  for (const peer of crossSignals) {
    // Use the GREEN signal's hold duration for the same junction
    const greenSigAtJunction = greenSignals.find(g => {
      const gDoc = allSignals.find(a => a.signalId === g.signalId);
      if (!gDoc) return false;
      return haversineDistance(gDoc.latitude, gDoc.longitude, peer.latitude, peer.longitude) <= JUNCTION_RADIUS_M * 5;
    });
    const holdDuration = greenSigAtJunction?.holdDuration || maxHold;

    const triggered = await forceRedSignal({
      signalId:  peer.signalId,
      mqttTopic: peer.mqttTopic,
      duration:  holdDuration,
      sessionId,
      driverId,
    });

    if (triggered) {
      console.log('🔴 Cross-signal ' + peer.signalId + ' forced RED for ' + holdDuration + 's');
      emitToAll('signal:cross_red', {
        sessionId,
        signalId:   peer.signalId,
        signalName: peer.name || peer.signalId,
        duration:   holdDuration,
        reason:     'crossing_path_blocked_for_emergency',
      });
    }
  }
};

/**
 * Angular difference between two bearings (0–180°).
 * Used to detect crossing signals vs parallel signals.
 */
const angularDifference = (b1, b2) => {
  const diff = Math.abs(b1 - b2) % 360;
  return diff > 180 ? 360 - diff : diff;
};

/**
 * Clean up corridor registry and route cache when session ends.
 */
const clearCorridor = (sessionId) => {
  for (const [signalId, entry] of corridorRegistry.entries()) {
    if (entry.sessionId === sessionId) {
      corridorRegistry.delete(signalId);
    }
  }
  clearRouteCache(sessionId);
};

/**
 * Detect if the vehicle has passed any signals in the active corridor.
 * If the vehicle is now > 30m past the signal, revert to normal immediately.
 */
const revertPassedSignals = async ({ sessionId, lat, lng, allSignals, driverId }) => {
  const travelBearing = calculateBearing(lat, lng, 0, 0); // Placeholder, will compute inside loop

  for (const [signalId, entry] of corridorRegistry.entries()) {
    if (entry.sessionId === sessionId) {
      const signal = allSignals.find(s => s.signalId === signalId);
      if (!signal) continue;

      const distToSignal = haversineDistance(lat, lng, signal.latitude, signal.longitude);
      
      // Hysteresis: Only revert if we are DEFINITELY past the signal and moving away.
      let isPassed = false;
      if (entry.destLat && entry.destLng) {
        const vehToDest = haversineDistance(lat, lng, entry.destLat, entry.destLng);
        const sigToDest = haversineDistance(signal.latitude, signal.longitude, entry.destLat, entry.destLng);
        
        // 1. Must be at least 60m past the signal center
        // 2. Must be significantly closer to destination than the signal is
        isPassed = (distToSignal > 60) && (vehToDest < sigToDest - 40);

        // 3. (Optional) Check bearing: angle between (Vehicle->Signal) and (Vehicle->Destination) 
        // should be > 90 degrees if the signal is behind us.
        const bearingToSig  = calculateBearing(lat, lng, signal.latitude, signal.longitude);
        const bearingToDest = calculateBearing(lat, lng, entry.destLat, entry.destLng);
        const angleDiff     = angularDifference(bearingToSig, bearingToDest);
        
        if (angleDiff < 100) isPassed = false; // Signal is still somewhat in front of us
      }

      if (isPassed) {
        console.log(`✅ Vehicle passed signal ${signalId} (dist:${Math.round(distToSignal)}m, angle:${Math.round(angularDifference(calculateBearing(lat, lng, signal.latitude, signal.longitude), calculateBearing(lat, lng, entry.destLat, entry.destLng)))}°) — reverting`);
        await revertSignal({ signalId, mqttTopic: signal.mqttTopic, sessionId, driverId });
        corridorRegistry.delete(signalId);
      }
    }
  }
};

module.exports = { buildGreenWaveCorridor, clearCorridor, findSignalsOnRoute, fetchORSPolyline, revertPassedSignals };
