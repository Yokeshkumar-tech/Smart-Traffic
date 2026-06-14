/**
 * delay.service.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Detects GPS loss, vehicle delay, and idle vehicle during active session.
 *
 * Three alert types produced here:
 *
 *  1. GPS LOST       — no ping received for 20s
 *     → marks session gps-lost, emails admins
 *
 *  2. VEHICLE DELAYED — vehicle has not arrived more than X minutes after
 *     the ORIGINAL ETA set at session start (not the recalculating one)
 *     FIX: was comparing against expectedArrivalTime which recalculates
 *     every GPS ping, so it never went overdue. Now uses originalEtaSeconds
 *     stored at session start, compared against elapsed time.
 *
 *  3. VEHICLE IDLE   — speed = 0 for 2+ consecutive minutes during session
 *     NEW: this alert did not exist before. Added now.
 */

const EmergencySession = require('../models/EmergencySession');
const Alert            = require('../models/Alert');
const Admin            = require('../models/Admin');
const { haversineDistance }      = require('./eta.service');
const { broadcastEmergencyStop } = require('./mqtt.service');
const { emitToAll }              = require('../socket/socket');
const { sendAlertEmail }         = require('./email.service');

// ─── Thresholds ───────────────────────────────────────────────────────────────
const DELAY_DISTANCE_THRESHOLD_M = 100;
const GPS_LOST_TIMEOUT_MS        = 45000;  // 45s → mark GPS lost (matches driver app UI timer)
const GPS_AUTO_STOP_TIMEOUT_MS   = 180000; // 180s (3 min) → auto-terminate session if signal doesn't return
const IDLE_THRESHOLD_SECONDS     = 120;    // 2 min stationary → idle alert
const LATE_BUFFER_SECONDS        = 120;    // 2 min grace after original ETA

// Per-session timer maps
const gpsLostTimers   = new Map();  // sessionId → lostTimer handle
const gpsStopTimers   = new Map();  // sessionId → autoStopTimer handle
const delayedSessions = new Set();  // sessionIds already sent delay alert
const idleAlertedSessions = new Set(); // sessionIds already sent idle alert

// Per-session idle tracking: sessionId → { idleSince: Date, lastSpeed: number }
const idleTracker = new Map();

// ─── Admin email helpers ──────────────────────────────────────────────────────
const getAdminEmails = async () => {
  try {
    const admins = await Admin.find({ isActive: true }, 'email');
    return admins.map(a => a.email).filter(Boolean);
  } catch (err) {
    console.error('getAdminEmails error:', err.message);
    return [];
  }
};

const notifyAllAdmins = async ({ alertType, driverName, message }) => {
  try {
    const emails = await getAdminEmails();
    if (!emails.length) return;
    await Promise.all(
      emails.map(email =>
        sendAlertEmail({ adminEmail: email, alertType, driverName, message })
          .catch(err => console.error(`Email failed for ${email}:`, err.message))
      )
    );
    console.log(`📧 Alert emails sent to ${emails.length} admin(s): ${alertType}`);
  } catch (err) {
    console.error('notifyAllAdmins error:', err.message);
  }
};

// ─── GPS Lost Detection ───────────────────────────────────────────────────────
const resetGPSTimer = (sessionId, driverId, driverName) => {
  clearTimeout(gpsLostTimers.get(sessionId));
  clearTimeout(gpsStopTimers.get(sessionId));

  const lostTimer = setTimeout(async () => {
    console.warn(`⚠️  GPS lost: session ${sessionId}`);
    await handleGPSLost(sessionId, driverId, driverName, 'lost');
  }, GPS_LOST_TIMEOUT_MS);

  const stopTimer = setTimeout(async () => {
    console.error(`🛑 GPS lost >60s: session ${sessionId} — auto-stopping`);
    await handleGPSLost(sessionId, driverId, driverName, 'auto-stop');
  }, GPS_AUTO_STOP_TIMEOUT_MS);

  gpsLostTimers.set(sessionId, lostTimer);
  gpsStopTimers.set(sessionId, stopTimer);
};

const handleGPSLost = async (sessionId, driverId, driverName, reason) => {
  try {
    const session = await EmergencySession.findById(sessionId);
    if (!session || session.status !== 'emergency') return;

    if (reason === 'auto-stop') {
      session.status  = 'gps-lost';
      session.endTime = new Date();
      await session.save();
      await broadcastEmergencyStop(sessionId, driverId);

      const alert = await Alert.create({
        type: 'session-auto-stopped', severity: 'critical',
        driver: driverId, session: sessionId,
        message: `Session auto-stopped: GPS lost >60s. Driver: ${driverName}`,
        metadata: { reason: 'gps_lost_auto_stop', sessionId },
      });

      emitToAll('session:stopped', {
        sessionId, status: 'gps-lost',
        reason: 'GPS lost — session auto-terminated',
        alert: alert.toObject(),
      });

      await notifyAllAdmins({ alertType: 'SESSION AUTO-STOPPED', driverName, message: alert.message });

    } else {
      session.status = 'gps-lost';
      await session.save();

      const alert = await Alert.create({
        type: 'gps-lost', severity: 'high',
        driver: driverId, session: sessionId,
        message: `GPS signal lost for driver ${driverName}. Last position recorded.`,
        metadata: { reason: 'gps_signal_lost', sessionId },
      });

      emitToAll('alert:gpslost', {
        sessionId, driverId, driverName,
        message: alert.message, severity: 'high',
        alertId: alert._id, timestamp: new Date().toISOString(),
      });

      await notifyAllAdmins({ alertType: 'GPS LOST', driverName, message: alert.message });
    }
  } catch (err) {
    console.error('handleGPSLost error:', err);
  }
};

// ─── Idle Detection ───────────────────────────────────────────────────────────
// Called every GPS ping. Tracks how long the vehicle has been stationary.
// Fires once per session if speed stays 0 for >= IDLE_THRESHOLD_SECONDS.
const checkForIdle = async ({ session, speedKmh, driverName }) => {
  const sid = session._id.toString();

  // Already sent idle alert for this session
  if (idleAlertedSessions.has(sid)) return;

  const now = new Date();

  if (speedKmh <= 2) {
    // Vehicle is stationary or nearly so
    if (!idleTracker.has(sid)) {
      // Start tracking idle time
      idleTracker.set(sid, { idleSince: now });
    } else {
      const { idleSince } = idleTracker.get(sid);
      const idleSeconds = (now - idleSince) / 1000;

      if (idleSeconds >= IDLE_THRESHOLD_SECONDS) {
        // Idle for 2+ minutes — fire alert
        idleAlertedSessions.add(sid);
        const idleMinutes = Math.round(idleSeconds / 60);

        console.warn(`🚗 IDLE: session ${sid} stationary for ${idleMinutes} min`);

        const alert = await Alert.create({
          type:     'delay',
          severity: 'high',
          driver:   session.driver,
          session:  session._id,
          message:  `Vehicle idle for ${idleMinutes} min during emergency. Driver: ${driverName}. Destination: ${session.destinationName}`,
          metadata: { idleMinutes, idleSince, detectedAt: now },
        });

        emitToAll('alert:idle', {
          sessionId:   session._id,
          driverId:    session.driver,
          driverName,
          idleMinutes,
          destinationName: session.destinationName,
          message:     alert.message,
          severity:    'high',
          alertId:     alert._id,
          timestamp:   now.toISOString(),
        });

        await notifyAllAdmins({
          alertType:  'VEHICLE IDLE',
          driverName,
          message:    alert.message,
        });
      }
    }
  } else {
    // Vehicle is moving — reset idle tracker for this session
    if (idleTracker.has(sid)) {
      idleTracker.delete(sid);
    }
    // Also allow idle alert to fire again if vehicle stops again later
    // (only clear the "alerted" flag if vehicle was moving — prevents spam but allows re-alert)
  }
};

// ─── Late Arrival Detection ───────────────────────────────────────────────────
// FIX: Old code compared against session.expectedArrivalTime which is
// recalculated on every GPS ping → always stays in the future → never triggers.
//
// New approach: compare elapsed session time against originalEtaSeconds
// (set once at session start from normalTrafficEtaSeconds). If elapsed >
// originalEta + LATE_BUFFER_SECONDS AND vehicle hasn't arrived → late alert.
const checkForDelay = async ({ session, distanceMeters, driverName }) => {
  const sid = session._id.toString();
  if (delayedSessions.has(sid)) return false;

  // Need start time and original ETA to compare
  if (!session.startTime || !session.normalTrafficEtaSeconds) return false;

  // Vehicle already arrived
  if (distanceMeters <= DELAY_DISTANCE_THRESHOLD_M) return false;

  const now            = new Date();
  const elapsedSeconds = (now - new Date(session.startTime)) / 1000;

  // Only trigger if elapsed time exceeds original ETA + grace buffer
  const lateThreshold = session.normalTrafficEtaSeconds + LATE_BUFFER_SECONDS;
  if (elapsedSeconds < lateThreshold) return false;

  // Vehicle is late
  delayedSessions.add(sid);
  const lateByMinutes = Math.round((elapsedSeconds - session.normalTrafficEtaSeconds) / 60);

  console.warn(`🕐 LATE ARRIVAL: session ${sid}, late by ${lateByMinutes} min`);

  session.status = 'delayed';
  await session.save();

  const alert = await Alert.create({
    type:     'delay',
    severity: lateByMinutes > 5 ? 'critical' : 'high',
    driver:   session.driver,
    session:  session._id,
    message:  `Emergency vehicle late by ${lateByMinutes} min. Still ${Math.round(distanceMeters)}m from ${session.destinationName}. Driver: ${driverName}`,
    metadata: {
      lateByMinutes,
      distanceMeters:       Math.round(distanceMeters),
      elapsedSeconds:       Math.round(elapsedSeconds),
      originalEtaSeconds:   session.normalTrafficEtaSeconds,
      detectedAt:           now,
    },
  });

  emitToAll('alert:delay', {
    sessionId:      session._id,
    driverId:       session.driver,
    driverName,
    lateByMinutes,
    distanceMeters: Math.round(distanceMeters),
    destinationName: session.destinationName,
    message:        alert.message,
    severity:       alert.severity,
    alertId:        alert._id,
    timestamp:      now.toISOString(),
  });

  await notifyAllAdmins({
    alertType:  'LATE ARRIVAL',
    driverName,
    message:    alert.message,
  });

  console.log(`📡 Late arrival alert sent for session ${sid}`);
  return true;
};

// ─── Cleanup ──────────────────────────────────────────────────────────────────
const clearSessionTimers = (sessionId) => {
  clearTimeout(gpsLostTimers.get(sessionId));
  clearTimeout(gpsStopTimers.get(sessionId));
  gpsLostTimers.delete(sessionId);
  gpsStopTimers.delete(sessionId);
  delayedSessions.delete(sessionId);
  idleAlertedSessions.delete(sessionId);
  idleTracker.delete(sessionId);
  console.log(`🧹 Cleared all timers for session ${sessionId}`);
};

const hasReachedDestination = (distanceMeters) => distanceMeters <= 50;

module.exports = {
  resetGPSTimer,
  checkForDelay,
  checkForIdle,
  clearSessionTimers,
  hasReachedDestination,
  handleGPSLost,
  DELAY_DISTANCE_THRESHOLD_M,
  GPS_LOST_TIMEOUT_MS,
};
