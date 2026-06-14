/**
 * mqtt.service.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles all MQTT publishing for traffic signal overrides.
 *
 * Responsibilities:
 *   • Publish GREEN override commands to ESP32 devices
 *   • Publish STOP/REVERT commands
 *   • Broadcast emergency STOP to all signals
 *   • Log every trigger to TriggerLog collection
 *   • Track active overrides in memory to prevent duplicate triggers
 */

const TriggerLog = require('../models/TriggerLog');
const TrafficSignal = require('../models/TrafficSignal');
const { calculateOverrideDuration } = require('./eta.service');

// In-memory set of currently overridden signal IDs
// Prevents re-triggering the same signal while it's already GREEN
const activeOverrides = new Map(); // signalId → { expiresAt, sessionId }

// ─── Publish Signal Override ──────────────────────────────────────────────────

/**
 * Override a single traffic signal to GREEN for the approaching emergency vehicle.
 *
 * @param {object} params
 * @param {string} params.signalId        - e.g. "SIG-001"
 * @param {string} params.mqttTopic       - e.g. "traffic/signal/SIG-001"
 * @param {number} params.etaSeconds      - Vehicle ETA to this signal (seconds)
 * @param {string} params.sessionId       - EmergencySession ID for traceability
 * @param {string} params.driverId        - Driver ObjectId
 * @returns {boolean} true if published, false if skipped (already active)
 */
const overrideSignal = async ({ signalId, mqttTopic, etaSeconds, sessionId, driverId }) => {
  // If already overridden by the same session, we skip MQTT publish but return TRUE 
  // so the corridor engine knows it's still active and can refresh the UI timer.
  const existing = activeOverrides.get(signalId);
  if (existing && existing.sessionId === sessionId && existing.expiresAt > Date.now()) {
    return true; 
  }

  const { getMQTTClient } = require('../config/mqtt');
  const client = getMQTTClient();

  if (!client || !client.connected) {
    console.error(`❌ MQTT client not connected — cannot override ${signalId}`);
    return false;
  }

  const duration = calculateOverrideDuration(etaSeconds);

  const payload = JSON.stringify({
    action: 'GREEN',
    duration,           // seconds ESP32 should hold GREEN
    eta: etaSeconds,    // informational — how far away the vehicle is
    sessionId,
    timestamp: Date.now(),
  });

  return new Promise((resolve) => {
    client.publish(mqttTopic, payload, { qos: 1, retain: false }, async (err) => {
      if (err) {
        console.error(`❌ MQTT publish failed for ${signalId}:`, err.message);
        resolve(false);
        return;
      }

      console.log(`🚦 Signal ${signalId} → GREEN for ${duration}s (ETA: ${etaSeconds}s)`);

      // Track active override in memory
      activeOverrides.set(signalId, {
        sessionId,
        expiresAt: Date.now() + duration * 1000,
      });

      // Schedule removal from active map
      setTimeout(() => {
        const current = activeOverrides.get(signalId);
        if (current?.sessionId === sessionId) {
          activeOverrides.delete(signalId);
        }
      }, (duration + 5) * 1000);

      // Update signal status in DB (non-blocking)
      TrafficSignal.findOneAndUpdate(
        { signalId },
        { currentStatus: 'overridden', lastOverrideAt: new Date() }
      ).catch(console.error);

      // Write trigger log
      try {
        await TriggerLog.create({
          driver: driverId,
          session: sessionId,
          signalId,
          eta: etaSeconds,
          overrideDuration: duration,
          action: 'GREEN',
          success: true,
        });
      } catch (logErr) {
        console.warn('TriggerLog write failed:', logErr.message);
      }

      resolve(true);
    });
  });
};

// ─── Force Crossing Signal RED ────────────────────────────────────────────────

/**
 * Force a crossing signal to hold RED for a specified duration.
 * Called for signals on roads that cross the emergency vehicle's path.
 * Prevents cross-traffic from entering the junction while the vehicle passes.
 *
 * @param {string} params.signalId
 * @param {string} params.mqttTopic
 * @param {number} params.duration    seconds to hold RED
 * @param {string} params.sessionId
 * @param {string} params.driverId
 * @returns {boolean}
 */
const forceRedSignal = async ({ signalId, mqttTopic, duration, sessionId, driverId }) => {
  const { getMQTTClient } = require('../config/mqtt');
  const client = getMQTTClient();

  if (!client?.connected) {
    console.error(`❌ MQTT not connected — cannot force RED on ${signalId}`);
    return false;
  }

  const payload = JSON.stringify({
    action:    'RED_OVERRIDE',  // distinct from normal RED — ESP32 must hold, not cycle
    duration,                   // seconds to stay RED
    sessionId,
    timestamp: Date.now(),
  });

  return new Promise((resolve) => {
    client.publish(mqttTopic, payload, { qos: 1, retain: false }, async (err) => {
      if (err) {
        console.error(`❌ RED_OVERRIDE publish failed for ${signalId}:`, err.message);
        resolve(false);
        return;
      }

      console.log(`🔴 Signal ${signalId} → RED_OVERRIDE for ${duration}s (cross-traffic blocked)`);

      // Track in activeOverrides so broadcastEmergencyStop clears it
      activeOverrides.set(signalId, {
        sessionId,
        expiresAt:  Date.now() + duration * 1000,
        type:       'red_override',
      });

      setTimeout(() => {
        const cur = activeOverrides.get(signalId);
        if (cur?.sessionId === sessionId) activeOverrides.delete(signalId);
      }, (duration + 5) * 1000);

      TrafficSignal.findOneAndUpdate(
        { signalId },
        { currentStatus: 'cross-blocked', lastOverrideAt: new Date() }
      ).catch(console.error);

      try {
        await TriggerLog.create({
          driver:           driverId,
          session:          sessionId,
          signalId,
          overrideDuration: duration,
          action:           'RED_OVERRIDE',
          success:          true,
        });
      } catch (e) { /* non-critical */ }

      resolve(true);
    });
  });
};

// ─── Revert Signal ────────────────────────────────────────────────────────────

/**
 * Manually revert a single signal back to normal cycle.
 * ESP32 has its own auto-revert, but this sends an explicit command.
 *
 * @param {string} signalId
 * @param {string} mqttTopic
 * @param {string} sessionId
 * @param {string} driverId
 */
const revertSignal = async ({ signalId, mqttTopic, sessionId, driverId }) => {
  const { getMQTTClient } = require('../config/mqtt');
  const client = getMQTTClient();

  if (!client?.connected) return false;

  const payload = JSON.stringify({
    action: 'STOP',
    sessionId,
    timestamp: Date.now(),
  });

  return new Promise((resolve) => {
    client.publish(mqttTopic, payload, { qos: 1 }, async (err) => {
      if (err) {
        console.error(`❌ Revert failed for ${signalId}:`, err.message);
        resolve(false);
        return;
      }

      console.log(`🔴 Signal ${signalId} → REVERTED to normal`);
      activeOverrides.delete(signalId);

      TrafficSignal.findOneAndUpdate(
        { signalId },
        { currentStatus: 'normal' }
      ).catch(console.error);

      // Log the revert
      TriggerLog.create({
        driver: driverId,
        session: sessionId,
        signalId,
        action: 'REVERT',
        success: true,
      }).catch(console.warn);

      resolve(true);
    });
  });
};

// ─── Emergency Broadcast Stop ─────────────────────────────────────────────────

/**
 * Broadcast STOP to all active signals for a session.
 * Called when:
 *   - Driver stops emergency mode
 *   - Admin manually stops session
 *   - GPS is lost > 30 seconds
 *   - Session auto-terminates
 *
 * @param {string} sessionId
 * @param {string} driverId
 */
const broadcastEmergencyStop = async (sessionId, driverId) => {
  const { getMQTTClient } = require('../config/mqtt');
  const client = getMQTTClient();

  if (!client?.connected) return;

  const payload = JSON.stringify({
    action: 'STOP',
    sessionId,
    reason: 'emergency_ended',
    timestamp: Date.now(),
  });

  // 1. Broadcast to global emergency stop topic — all ESP32s listen to this
  client.publish('traffic/emergency/stop', payload, { qos: 1 });
  console.log(`🛑 Emergency broadcast STOP for session ${sessionId}`);

  // 2. Also revert any specifically tracked overrides for this session
  for (const [signalId, override] of activeOverrides.entries()) {
    if (override.sessionId === sessionId) {
      // Find the signal to get its mqttTopic
      try {
        const signal = await TrafficSignal.findOne({ signalId });
        if (signal) {
          client.publish(
            signal.mqttTopic,
            JSON.stringify({ action: 'STOP', sessionId, timestamp: Date.now() }),
            { qos: 1 }
          );
        }
      } catch (e) {
        console.warn(`Revert broadcast failed for ${signalId}:`, e.message);
      }
      activeOverrides.delete(signalId);
    }
  }

  // 3. Reset all signal statuses in DB for this session (overridden=GREEN + cross-blocked=RED)
  await TrafficSignal.updateMany(
    { currentStatus: { $in: ['overridden', 'cross-blocked'] } },
    { currentStatus: 'normal' }
  ).catch(console.error);
};

// ─── Heartbeat Publisher ──────────────────────────────────────────────────────

/**
 * Publish a heartbeat so ESP32 devices know the backend is alive.
 * ESP32 will revert signals if it stops receiving heartbeats.
 * Called every 5 seconds during active sessions.
 *
 * @param {string} sessionId
 */
const publishHeartbeat = (sessionId) => {
  const { getMQTTClient } = require('../config/mqtt');
  const client = getMQTTClient();

  if (!client?.connected) return;

  client.publish(
    'traffic/heartbeat',
    JSON.stringify({ alive: true, sessionId, ts: Date.now() }),
    { qos: 0 } // QoS 0 — fire and forget for heartbeats
  );
};

// ─── Utility: Get active override info ────────────────────────────────────────
const getActiveOverride = (signalId) => activeOverrides.get(signalId) || null;
const clearAllOverrides = () => activeOverrides.clear();

module.exports = {
  overrideSignal,
  forceRedSignal,
  revertSignal,
  broadcastEmergencyStop,
  publishHeartbeat,
  getActiveOverride,
  clearAllOverrides,
};
