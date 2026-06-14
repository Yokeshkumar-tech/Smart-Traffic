/**
 * gps.engine.js — Upgraded
 * ─────────────────────────────────────────────────────────────────────────────
 * Changes:
 *   1. Uses corridor.service — pre-clears next 3 signals (green wave)
 *   2. Uses impact.service  — calculates live time saved per GPS ping
 *   3. Sends timeSaved to driver app in every GPS response
 *   4. finalizeSessionImpact() called on arrival (stores definitive numbers)
 *   5. clearCorridor() called on session end
 */

const EmergencySession  = require('../models/EmergencySession');
const TrafficSignal     = require('../models/TrafficSignal');
const { calculateETA, findNearbySignals, haversineDistance } = require('../services/eta.service');
const { publishHeartbeat }               = require('../services/mqtt.service');
const { resetGPSTimer, checkForDelay, checkForIdle, clearSessionTimers, hasReachedDestination } = require('../services/delay.service');
const { estimateNormalTrafficEta }       = require('../services/analytics.service');
const { buildGreenWaveCorridor, clearCorridor, fetchORSPolyline, revertPassedSignals } = require('../services/corridor.service');
const { calculateLiveImpact, finalizeSessionImpact } = require('../services/impact.service');
const { emitToAll } = require('../socket/socket');

const SIGNAL_PRE_TRIGGER_M = 500;

// ─── In-memory signal cache ───────────────────────────────────────────────────
// TrafficSignal.find() was called on EVERY GPS ping — expensive MongoDB read.
// Signals almost never change during a session. Cache them for 60 seconds.
let _signalCache = null;
let _signalCacheExpiry = 0;
const SIGNAL_CACHE_TTL_MS = 60000; // 60 seconds

const getCachedSignals = async () => {
  if (_signalCache && Date.now() < _signalCacheExpiry) return _signalCache;
  _signalCache = await TrafficSignal.find({ isActive: true }).lean();
  _signalCacheExpiry = Date.now() + SIGNAL_CACHE_TTL_MS;
  return _signalCache;
};

const invalidateSignalCache = () => { _signalCache = null; };



const fs = require('fs');
const processGPSUpdate = async (params) => {
  try {
    return await _processGPSUpdate(params);
  } catch (err) {
    fs.appendFileSync('crash.log', new Date().toISOString() + '\\n' + err.stack + '\\n\\n');
    console.error("🔥 processGPSUpdate CRASH:", err);
    throw err;
  }
};

const _processGPSUpdate = async ({ sessionId, lat, lng, speed, driver }) => {
  const session = await EmergencySession.findById(sessionId);
  if (!session)                        throw new Error('Session not found');
  if (session.status === 'completed')  throw new Error('Session already completed');

  // GPS recovered — phone was marked gps-lost but pings are arriving again
  // This happens when: network was slow, app was backgrounded, or timeout was too tight
  if (session.status === 'gps-lost') {
    session.status = 'emergency';
    console.log(`📡 GPS recovered for session ${sessionId} — restoring to emergency`);
    emitToAll('session:gps_recovered', {
      sessionId,
      driverId:   driver._id,
      driverName: driver.name,
      message:    `GPS signal restored for ${driver.name}`,
      timestamp:  new Date().toISOString(),
    });
  }

  // ── Reset timer early ─────────────────────────────────────────────────────
  // Fix for "GPS Lost" false positives: Any ping from the app means connection is alive.
  // Reset the timer even if the position is later rejected by the jump filter.
  resetGPSTimer(sessionId, driver._id.toString(), driver.name);

  // ── GPS Jump Filtering (Sanity Check) ─────────────────────────────────────
  // If the vehicle 'teleported' > 150m since the last ping (3s ago), it's a jump.
  // 150m in 3s = 50m/s = 180 km/h. rejecting anything above that for urban safety.
  // We skip this for the first 5 pings because the transition from the cached 
  // Phase 1 location to the real Phase 3 GPS lock can look like a massive jump.
  if (session.gpsHistory && session.gpsHistory.length > 5) {
    const lastPos = session.gpsHistory[session.gpsHistory.length - 1];
    const distFromLast = haversineDistance(lat, lng, lastPos.lat, lastPos.lng);
    const timeDiffSec = (Date.now() - new Date(lastPos.timestamp).getTime()) / 1000;
    
    if (timeDiffSec > 0 && (distFromLast / timeDiffSec) > 50) { // > 50m/s = 180km/h
      console.warn(`🛑 GPS JUMP DETECTED: session ${sessionId} moved ${Math.round(distFromLast)}m in ${timeDiffSec.toFixed(1)}s. Rejecting update.`);
      return { 
        status: session.status, 
        etaSeconds: session.etaSeconds || 0, 
        distanceMeters: session.distanceMeters || 0,
        warning: 'GPS signal instability detected. Position ignored.'
      };
    }
  }

  // ── Determine Active Target (Phase 1 vs Phase 2) ────────────────────────
  let activeDestLat = session.destinationLat;
  let activeDestLng = session.destinationLng;

  if (session.currentPhase === 1 && session.patientLat && session.patientLng) {
    activeDestLat = session.patientLat;
    activeDestLng = session.patientLng;
  } else if (session.currentPhase === 2 && session.hospitalLat && session.hospitalLng) {
    activeDestLat = session.hospitalLat;
    activeDestLng = session.hospitalLng;
  }

  // ── ETA to active destination ──────────────────────────────────────────────
  const { etaSeconds, distanceMeters } = calculateETA(
    lat, lng,
    activeDestLat, activeDestLng,
    speed, driver.authorizedVehicleType
  );

  const now = new Date();
  session.currentLat          = lat;
  session.currentLng          = lng;
  session.speed               = speed;
  session.lastUpdated         = now;
  session.expectedArrivalTime = new Date(now.getTime() + etaSeconds * 1000);
  if (speed > (session.peakSpeedKmh || 0)) session.peakSpeedKmh = speed;

  if (!session.normalTrafficEtaSeconds) {
    session.normalTrafficEtaSeconds = estimateNormalTrafficEta(
      distanceMeters, driver.authorizedVehicleType
    );
  }

  session.gpsHistory.push({ lat, lng, speed, timestamp: now });
  if (session.gpsHistory.length > 500) session.gpsHistory = session.gpsHistory.slice(-500);

  // ── Arrival check ─────────────────────────────────────────────────────────
  if (hasReachedDestination(distanceMeters)) {
    if (session.currentPhase === 1 && session.patientLat && session.patientLng) {
      // Reached pickup point, switch to Phase 2
      session.currentPhase = 2;
      console.log(`📍 Phase 1 complete. Session ${sessionId} switching to Phase 2 (Hospital)`);
      emitToAll('session:phase_update', {
        sessionId,
        currentPhase: 2,
        message: `${driver.name} arrived at pickup location. Proceeding to destination.`,
      });
      // Will continue to calculate route to phase 2 in the next steps
    } else {
      // Final destination reached
      session.status  = 'completed';
    session.endTime = now;

    // Finalize impact numbers
    finalizeSessionImpact(session);
    await session.save();
    clearSessionTimers(sessionId);
    clearCorridor(sessionId);

    emitToAll('session:completed', {
      sessionId,
      driverId:             driver._id,
      driverName:           driver.name,
      timeSavedSeconds:     session.timeSavedSeconds,
      timeSavedFormatted:   formatSaved(session.timeSavedSeconds),
      actualDurationSeconds:session.actualDurationSeconds,
      signalsClearedCount:  session.signalsClearedCount,
      message: `${driver.name} arrived. Saved ${formatSaved(session.timeSavedSeconds)} vs normal traffic.`,
    });

      return { status: 'completed', etaSeconds: 0, distanceMeters: 0 };
    }
  }

  // Timer was already reset at the top of this function
  // ── GREEN WAVE corridor pre-clearing ─────────────────────────────────────
  const allSignals = await getCachedSignals(); // cached 60s — saves a MongoDB read every ping

  const corridorCleared = await buildGreenWaveCorridor({
    sessionId,
    lat, lng,
    destLat:     activeDestLat,
    destLng:     activeDestLng,
    speedKmh:    speed,
    vehicleType: driver.authorizedVehicleType,
    driverId:    driver._id.toString(),
    allSignals,
    session,
  });

  // Merge corridor results into session object — avoids second DB write (findByIdAndUpdate)
  if (corridorCleared.length > 0) {
    const congestionEntries = corridorCleared.map(s => ({
      signalId:        s.signalId,
      congestionLevel: s.congestionLevel,
      slowdownFactor:  s.slowdownFactor,
      delaySeconds:    s.delaySeconds,
    }));
    const avgRatio = corridorCleared.reduce((a, s) => a + (1 / (s.slowdownFactor || 1)), 0) / corridorCleared.length;
    session.signalsClearedCount = (session.signalsClearedCount || 0) + corridorCleared.length;
    session.avgCongestionRatio  = parseFloat(avgRatio.toFixed(2));
    session.congestionProfile   = [...(session.congestionProfile || []), ...congestionEntries];
  }

  // Single save — combines position update + corridor results (was 2 DB writes before)
  await session.save();

  // ── Immediate Revert for Passed Signals ───────────────────────────────────
  // Detect if we just passed a signal we previously turned green.
  // If distance to a signal is now increasing and we are > 30m past it, revert it.
  await revertPassedSignals({ sessionId, lat, lng, allSignals, driverId: driver._id.toString() });

  // Upcoming signals for UI display
  const upcomingSignals = findNearbySignals(
    lat, lng,
    activeDestLat, activeDestLng,
    allSignals, SIGNAL_PRE_TRIGGER_M
  );

  publishHeartbeat(sessionId);

  await checkForDelay({ session, distanceMeters, driverName: driver.name });
  await checkForIdle({ session, speedKmh: speed, driverName: driver.name });

  // ── Live impact calculation ───────────────────────────────────────────────
  const impact = calculateLiveImpact(session, distanceMeters);

  // ── WebSocket update to admin ─────────────────────────────────────────────
  // Attach the current route polyline so the admin map always has the real road path.
  // fetchORSPolyline returns from cache — no extra ORS call here.
  const currentRoutes = await fetchORSPolyline(lat, lng, session);
  const currentPolyline = currentRoutes?.polyline || [];
  const altPolylines = currentRoutes?.altPolylines || [];

  emitToAll('gps:update', {
    sessionId,
    driverId:        driver._id,
    driverName:      driver.name,
    driverId_str:    driver.driverId,
    vehicleType:     driver.authorizedVehicleType,
    destinationName: session.destinationName,
    destinationLat:  session.destinationLat,
    destinationLng:  session.destinationLng,
    patientName:     session.patientName,
    patientLat:      session.patientLat,
    patientLng:      session.patientLng,
    hospitalName:    session.hospitalName,
    hospitalLat:     session.hospitalLat,
    hospitalLng:     session.hospitalLng,
    lat, lng, speed,
    etaSeconds, distanceMeters,
    status:          session.status,
    signalsCleared:  corridorCleared.map(s => s.signalId),
    signalsTriggered: corridorCleared, // Added to match frontend expectation in SocketContext
    corridorDetail:  corridorCleared.map(s => ({
      signalId:        s.signalId,
      name:            s.name,
      distanceM:       s.distanceM,
      etaSeconds:      s.etaSeconds,
      holdDuration:    s.holdDuration,
      congestionLevel: s.congestionLevel,
      congestionColor: s.congestionColor,
      slowdownFactor:  s.slowdownFactor,
    })),
    // Real road polyline from ORS — admin map uses this instead of fetching ORS itself
    routePolyline: session.currentPhase === 2 && currentRoutes.phase2Polyline?.length > 0 ? currentRoutes.phase2Polyline : currentPolyline,
    currentPhase:    session.currentPhase,
    altPolylines: altPolylines,
    impact,
    timestamp:       now.toISOString(),
  });

  const signalMsg = corridorCleared.length > 0
    ? `🌊 Green wave: ${corridorCleared.length} signal${corridorCleared.length > 1 ? 's' : ''} pre-cleared`
    : upcomingSignals.length > 0
    ? `${upcomingSignals.length} signal(s) ahead — monitoring`
    : 'No signals in range';

  return {
    status:           session.status,
    etaSeconds,
    distanceMeters,
    signalsTriggered: corridorCleared,
    upcomingSignals:  upcomingSignals.map(s => ({
      signalId:        s.signal.signalId,
      name:            s.signal.name,
      distanceToSignal: s.distanceToSignal,
    })),
    signalOverride: signalMsg,
    impact,   // ← sent to driver app — shows live time saved
  };
};

const formatSaved = (seconds) => {
  if (!seconds || seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
};

module.exports = { processGPSUpdate, invalidateSignalCache };
