/**
 * session.controller.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles all EmergencySession lifecycle endpoints for the driver app.
 *
 * Endpoints:
 *   POST /api/driver/session/start     → Create + begin emergency session
 *   POST /api/driver/session/gps       → Stream GPS (called every 3s by app)
 *   POST /api/driver/session/stop      → Driver manually ends session
 *   GET  /api/driver/session/active    → Check if driver has an active session
 *   GET  /api/driver/session/:id       → Get session details
 */

const axios          = require('axios');
const EmergencySession = require('../models/EmergencySession');
const Driver           = require('../models/Driver');
const TrafficSignal    = require('../models/TrafficSignal');
const { calculateETA } = require('../services/eta.service');
const { processGPSUpdate } = require('../engines/gps.engine');
const { broadcastEmergencyStop } = require('../services/mqtt.service');
const { clearSessionTimers } = require('../services/delay.service');
const { emitToAll } = require('../socket/socket');

const ORS_API_KEY        = process.env.ORS_API_KEY || '';
const ORS_DIRECTIONS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car/geojson';

/**
 * Fetch the ORS road polyline for this session once at start time.
 * We don't have the vehicle's GPS position at session start (the driver
 * hasn't sent a ping yet), so we use the destination as both endpoints
 * for now, and the corridor service refetches with real position on the
 * first GPS ping (REROUTE_THRESHOLD_M will trigger immediately).
 *
 * If the driver's first GPS position is available (sent in start body),
 * we use that. Otherwise we pass null and let the corridor service handle it.
 *
 * @returns {Array|null}  [{ lat, lng }, ...] or null
 */
const fetchInitialRoute = async (originLat, originLng, destLat, destLng) => {
  if (!ORS_API_KEY || !originLat || !originLng) return null;
  try {
    const res = await axios.post(
      ORS_DIRECTIONS_URL,
      { coordinates: [[originLng, originLat], [destLng, destLat]] },
      {
        headers: { 'Authorization': ORS_API_KEY, 'Content-Type': 'application/json' },
        timeout: 5000,
      }
    );
    const coords = res.data?.features?.[0]?.geometry?.coordinates;
    if (!coords?.length) return null;
    return coords.map(([lng, lat]) => ({ lat, lng }));
  } catch (err) {
    console.warn('fetchInitialRoute ORS error:', err.message);
    return null;
  }
};

// ─── Start Session ────────────────────────────────────────────────────────────

/**
 * POST /api/driver/session/start
 * Body: { destinationLat, destinationLng, destinationName }
 */
const startSession = async (req, res) => {
  res.set('Cache-Control', 'no-store'); 
  try {
    const { destinationLat, destinationLng, destinationName } = req.body;
    const driver = req.driver;

    // Validate destination
    if (!destinationLat || !destinationLng) {
      return res.status(400).json({ success: false, message: 'Destination coordinates are required.' });
    }

    const lat = parseFloat(destinationLat);
    const lng = parseFloat(destinationLng);

    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ success: false, message: 'Invalid destination coordinates.' });
    }

    // Check driver doesn't already have an active session
    const existingSession = await EmergencySession.findOne({
      driver: driver._id,
      status: { $in: ['emergency', 'delayed', 'gps-lost'] },
    });

    if (existingSession) {
      return res.status(409).json({
        success: false,
        message: 'You already have an active emergency session.',
        data: { sessionId: existingSession._id },
      });
    }

    const now = new Date();

    // Driver app can optionally send its current location so we fetch the route immediately.
    // If not provided, the corridor service fetches the route on the first GPS ping.
    const originLat = req.body.currentLat ? parseFloat(req.body.currentLat) : null;
    const originLng = req.body.currentLng ? parseFloat(req.body.currentLng) : null;

    // ── Fetch ORS road polyline (non-blocking — don't fail session if ORS is down) ──
    const routePolyline = await fetchInitialRoute(originLat, originLng, lat, lng);

    // Create session
    const session = await EmergencySession.create({
      driver: driver._id,
      vehicleType: driver.authorizedVehicleType,
      destinationLat:  lat,
      destinationLng:  lng,
      destinationName: destinationName || 'Destination',
      status:          'emergency',
      startTime:       now,
      routePolyline:   routePolyline || [],
    });

    console.log(routePolyline
      ? `🗺️  ORS route stored for session ${session._id}: ${routePolyline.length} points`
      : `⚠️  No initial ORS route for session ${session._id} — will fetch on first GPS ping`
    );

    // Notify admin dashboard — include polyline so it renders immediately
    emitToAll('session:started', {
      sessionId: session._id,
      driverId: driver._id,
      driverName: driver.name,
      driverId_str: driver.driverId,
      vehicleType: driver.authorizedVehicleType,
      destinationLat:  lat,
      destinationLng:  lng,
      destinationName: session.destinationName,
      routePolyline:   routePolyline || [],
      startTime: now.toISOString(),
    });

    console.log(`🚨 Session started: ${session._id} by driver ${driver.driverId}`);

    res.status(201).json({
      success: true,
      message: 'Emergency session started.',
      data: {
        session: {
          _id: session._id,
          status: session.status,
          startTime: session.startTime,
          destinationName: session.destinationName,
          vehicleType: session.vehicleType,
        },
      },
    });
  } catch (error) {
    console.error('startSession error:', error);
    res.status(500).json({ success: false, message: 'Server error starting session.' });
  }
};

// ─── GPS Update ───────────────────────────────────────────────────────────────

/**
 * POST /api/driver/session/gps
 * Body: { sessionId, lat, lng, speed }
 * Called every 3 seconds from driver app during active session.
 */
const updateGPS = async (req, res) => {
  try {
    const { sessionId, lat, lng, speed = 0 } = req.body;
    const driver = req.driver;

    // Validate inputs
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'sessionId is required.' });
    }

    const latitude  = parseFloat(lat);
    const longitude = parseFloat(lng);
    const speedKmh  = parseFloat(speed) || 0;

    if (isNaN(latitude) || isNaN(longitude)) {
      return res.status(400).json({ success: false, message: 'Valid lat/lng required.' });
    }

    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return res.status(400).json({ success: false, message: 'Coordinates out of range.' });
    }

    // Process GPS update through the engine
    const result = await processGPSUpdate({
      sessionId,
      lat: latitude,
      lng: longitude,
      speed: speedKmh,
      driver,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    if (error.message === 'Session not found') {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }
    if (error.message === 'Session already completed') {
      return res.status(200).json({ success: true, data: { status: 'completed' } });
    }
    console.error('updateGPS error:', error);
    res.status(500).json({ success: false, message: 'GPS update failed.' });
  }
};

// ─── Stop Session ─────────────────────────────────────────────────────────────

/**
 * POST /api/driver/session/stop
 * Body: { sessionId }
 */
const stopSession = async (req, res) => {
  try {
    const { sessionId } = req.body;
    const driver = req.driver;

    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'sessionId is required.' });
    }

    const session = await EmergencySession.findOne({
      _id: sessionId,
      driver: driver._id,
    });

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }

    if (!['emergency', 'delayed', 'gps-lost'].includes(session.status)) {
      return res.status(400).json({ success: false, message: 'Session is not active.' });
    }

    const now = new Date();
    session.status  = 'completed';
    session.endTime = now;
    await session.save();

    // 1. Broadcast MQTT stop to all ESP32s
    await broadcastEmergencyStop(sessionId, driver._id.toString());

    // 2. Clear GPS/delay timers
    clearSessionTimers(sessionId);

    // 3. Notify admin dashboard
    emitToAll('session:stopped', {
      sessionId,
      driverId: driver._id,
      driverName: driver.name,
      status: 'completed',
      stoppedBy: 'driver',
      timestamp: now.toISOString(),
    });

    console.log(`✅ Session ${sessionId} stopped by driver ${driver.driverId}`);

    res.status(200).json({
      success: true,
      message: 'Emergency session stopped. All signals reverted.',
      data: { sessionId, status: 'completed', endTime: now },
    });
  } catch (error) {
    console.error('stopSession error:', error);
    res.status(500).json({ success: false, message: 'Error stopping session.' });
  }
};

// ─── Get Active Session ───────────────────────────────────────────────────────

/**
 * GET /api/driver/session/active
 * Returns the driver's current active session if any.
 */
const getActiveSession = async (req, res) => {
  try {
    const session = await EmergencySession.findOne({
      driver: req.driver._id,
      status: { $in: ['emergency', 'delayed', 'gps-lost'] },
    }).sort({ createdAt: -1 });

    if (!session) {
      return res.status(200).json({ success: true, data: { session: null } });
    }

    res.status(200).json({ success: true, data: { session } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get Session By ID ────────────────────────────────────────────────────────

/**
 * GET /api/driver/session/:id
 */
const getSession = async (req, res) => {
  try {
    const session = await EmergencySession.findOne({
      _id: req.params.id,
      driver: req.driver._id,
    }).populate('driver', 'name driverId vehicleType');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }

    res.status(200).json({ success: true, data: { session } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * ── Update Idle Location ─────────────────────────────────────────────────────
 * POST /api/driver/location
 * Used for background tracking when NOT in an active session.
 */
const updateIdleLocation = async (req, res) => {
  try {
    const { lat, lng } = req.body;
    const driver = req.driver; // from protect middleware

    if (lat === undefined || lng === undefined) {
      return res.status(400).json({ success: false, message: 'Lat/Lng required' });
    }

    // Update driver record
    await Driver.findByIdAndUpdate(driver._id, {
      lastKnownLocation: { lat, lng },
      locationUpdatedAt: new Date()
    });

    // Broadcast to admins for live fleet map
    emitToAll('driver:update', {
      driverId: driver._id,
      driverName: driver.name,
      driverId_str: driver.driverId,
      vehicleType: driver.authorizedVehicleType,
      lat, lng,
      status: 'idle',
      timestamp: new Date().toISOString()
    });

    res.status(200).json({ success: true });
  } catch (error) {
    console.error('updateIdleLocation error:', error);
    res.status(500).json({ success: false, message: 'Server error updating idle location.' });
  }
};

module.exports = { startSession, updateGPS, stopSession, getActiveSession, getSession, updateIdleLocation };
