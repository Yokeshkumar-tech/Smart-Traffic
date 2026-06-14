/**
 * admin.session.controller.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Admin-side session monitoring and alert management endpoints.
 */

const EmergencySession = require('../models/EmergencySession');
const Alert            = require('../models/Alert');
const TriggerLog       = require('../models/TriggerLog');
const { broadcastEmergencyStop } = require('../services/mqtt.service');
const { clearSessionTimers } = require('../services/delay.service');
const { emitToAll } = require('../socket/socket');
const { fetchORSPolyline } = require('../services/corridor.service');

// ─── Get All Sessions ─────────────────────────────────────────────────────────

/**
 * GET /api/admin/sessions
 * Query: ?status=emergency&page=1&limit=20
 */
const getAllSessions = async (req, res) => {
  try {
    const { status, page = 1, limit = 20, driverId } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (driverId) filter.driver = driverId;

    const total = await EmergencySession.countDocuments(filter);
    const sessions = await EmergencySession.find(filter)
      .populate('driver', 'name driverId authorizedVehicleType phone')
      .select('-gpsHistory') // Exclude GPS history in listing (too large)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    res.status(200).json({
      success: true,
      data: { sessions, total, page: parseInt(page), pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('getAllSessions error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get Active Sessions (for live map) ──────────────────────────────────────

/**
 * GET /api/admin/sessions/active
 * Returns all currently active emergency sessions with latest GPS.
 */
const getActiveSessions = async (req, res) => {
  try {
    const sessions = await EmergencySession.find({
      status: { $in: ['emergency', 'delayed', 'gps-lost'] },
    })
      .populate('driver', 'name driverId authorizedVehicleType phone')
      .select('-gpsHistory');

    res.status(200).json({ success: true, data: { sessions } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get Session Detail with GPS History ──────────────────────────────────────

/**
 * GET /api/admin/sessions/:id
 */
const getSessionDetail = async (req, res) => {
  try {
    const session = await EmergencySession.findById(req.params.id)
      .populate('driver', 'name driverId authorizedVehicleType phone email');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }

    // Get related trigger logs
    const triggerLogs = await TriggerLog.find({ session: session._id })
      .sort({ triggerTime: -1 })
      .limit(50);

    res.status(200).json({
      success: true,
      data: { session, triggerLogs },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Manual Stop Session ──────────────────────────────────────────────────────

/**
 * POST /api/admin/sessions/:id/stop
 * Admin emergency stop — overrides even if session is in any active state.
 */
const adminStopSession = async (req, res) => {
  try {
    const session = await EmergencySession.findById(req.params.id)
      .populate('driver', 'name driverId');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }

    if (session.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Session already completed.' });
    }

    const now = new Date();
    session.status  = 'completed';
    session.endTime = now;
    await session.save();

    // Broadcast MQTT stop
    await broadcastEmergencyStop(session._id.toString(), session.driver._id.toString());

    // Clear timers
    clearSessionTimers(session._id.toString());

    // Notify all dashboards
    emitToAll('session:stopped', {
      sessionId: session._id,
      driverId: session.driver._id,
      driverName: session.driver.name,
      status: 'completed',
      stoppedBy: 'admin',
      adminId: req.admin._id,
      timestamp: now.toISOString(),
    });

    res.status(200).json({
      success: true,
      message: `Session for driver ${session.driver.driverId} stopped by admin.`,
    });
  } catch (error) {
    console.error('adminStopSession error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get All Alerts ───────────────────────────────────────────────────────────

/**
 * GET /api/admin/alerts
 * Query: ?read=false&type=delay&page=1&limit=20
 */
const getAllAlerts = async (req, res) => {
  try {
    const { read, type, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (read !== undefined) filter.read = read === 'true';
    if (type) filter.type = type;

    const total = await Alert.countDocuments(filter);
    const alerts = await Alert.find(filter)
      .populate('driver', 'name driverId authorizedVehicleType')
      .populate('session', 'status startTime destinationName')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    const unreadCount = await Alert.countDocuments({ read: false });

    res.status(200).json({
      success: true,
      data: { alerts, total, unreadCount, page: parseInt(page), pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Mark Alert as Read ───────────────────────────────────────────────────────

/**
 * PATCH /api/admin/alerts/:id/read
 */
const markAlertRead = async (req, res) => {
  try {
    const alert = await Alert.findByIdAndUpdate(
      req.params.id,
      { read: true, readAt: new Date() },
      { new: true }
    );

    if (!alert) return res.status(404).json({ success: false, message: 'Alert not found.' });

    res.status(200).json({ success: true, data: { alert } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/alerts/mark-all-read
 */
const markAllAlertsRead = async (req, res) => {
  try {
    await Alert.updateMany({ read: false }, { read: true, readAt: new Date() });
    res.status(200).json({ success: true, message: 'All alerts marked as read.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get Trigger Logs ─────────────────────────────────────────────────────────

/**
 * GET /api/admin/trigger-logs
 * Query: ?signalId=SIG-001&page=1&limit=50
 */
const getTriggerLogs = async (req, res) => {
  try {
    const { signalId, page = 1, limit = 50 } = req.query;
    const filter = {};
    if (signalId) filter.signalId = signalId;

    const total = await TriggerLog.countDocuments(filter);
    const logs = await TriggerLog.find(filter)
      .populate('driver', 'name driverId')
      .sort({ triggerTime: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    res.status(200).json({
      success: true,
      data: { logs, total, page: parseInt(page), pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Initialize Session by Admin ────────────────────────────────────────────────

/**
 * POST /api/admin/sessions/start
 * Body: { driverId, destinationLat, destinationLng, destinationName }
 */
const adminStartEmergencySession = async (req, res) => {
  try {
    const { 
      driverId, 
      patientLat, patientLng, patientName,
      hospitalLat, hospitalLng, hospitalName,
      destinationLat, destinationLng, destinationName 
    } = req.body;
    
    // Check if we have either the new two-point system or the old single-point system
    const hasPatientAndHospital = patientLat && patientLng && hospitalLat && hospitalLng;
    const hasSingleDest = destinationLat && destinationLng;

    if (!driverId || (!hasPatientAndHospital && !hasSingleDest)) {
      return res.status(400).json({ success: false, message: 'Driver ID and destination(s) are required.' });
    }

    const Driver = require('../models/Driver');
    const driver = await Driver.findById(driverId);
    if (!driver) {
      return res.status(404).json({ success: false, message: 'Driver not found.' });
    }

    // Check driver doesn't already have an active session
    const existingSession = await EmergencySession.findOne({
      driver: driver._id,
      status: { $in: ['emergency', 'delayed', 'gps-lost'] },
    });

    if (existingSession) {
      return res.status(409).json({
        success: false,
        message: 'Driver already has an active emergency session.',
        data: { sessionId: existingSession._id },
      });
    }

    let pLat, pLng, hLat, hLng, dLat, dLng;
    
    if (hasPatientAndHospital) {
      pLat = parseFloat(patientLat);
      pLng = parseFloat(patientLng);
      hLat = parseFloat(hospitalLat);
      hLng = parseFloat(hospitalLng);
      // For backwards compat, map destination to hospital
      dLat = hLat;
      dLng = hLng;
      if (isNaN(pLat) || isNaN(pLng) || isNaN(hLat) || isNaN(hLng)) {
        return res.status(400).json({ success: false, message: 'Invalid patient or hospital coordinates.' });
      }
    } else {
      dLat = parseFloat(destinationLat);
      dLng = parseFloat(destinationLng);
      if (isNaN(dLat) || isNaN(dLng)) {
        return res.status(400).json({ success: false, message: 'Invalid destination coordinates.' });
      }
    }

    // ── Geospatial Validation (Bounds check for Tamil Nadu / Theni region) ──
    // Tamil Nadu bounds approx: Lat 8.0 to 13.5, Lng 76.0 to 80.5
    const isWithinBounds = (lat, lng) => lat >= 8.0 && lat <= 13.5 && lng >= 76.0 && lng <= 80.5;

    if (hasPatientAndHospital) {
      if (!isWithinBounds(pLat, pLng)) {
        return res.status(400).json({ success: false, message: 'Geocoding mismatch: Pickup location is outside the operational region (Tamil Nadu). Please refine your search.' });
      }
      if (!isWithinBounds(hLat, hLng)) {
        return res.status(400).json({ success: false, message: 'Geocoding mismatch: Destination is outside the operational region (Tamil Nadu). Please refine your search.' });
      }
    } else {
      if (!isWithinBounds(dLat, dLng)) {
        return res.status(400).json({ success: false, message: 'Geocoding mismatch: Destination is outside the operational region (Tamil Nadu). Please refine your search.' });
      }
    }

    const now = new Date();

    // ── Fetch Initial Route (non-blocking) ──────────────────────────────────
    // Use a mock session object for fetchORSPolyline
    const mockSession = {
      patientLat: pLat, patientLng: pLng,
      hospitalLat: hLat, hospitalLng: hLng,
      destinationLat: dLat, destinationLng: dLng
    };
    // Fetch route from Patient to Hospital (starting at patient)
    // If no patient, fetch from Hospital to Hospital (will fallback to straight line)
    const initialRouteData = await fetchORSPolyline(pLat || dLat, pLng || dLng, mockSession);
    const initialRoute = initialRouteData?.polyline || [];

    // Create session (we leave routePolyline empty so it gets fetched on first GPS ping by the corridor service)
    const session = await EmergencySession.create({
      driver: driver._id,
      vehicleType: driver.authorizedVehicleType,
      destinationLat:  dLat,
      destinationLng:  dLng,
      destinationName: hasPatientAndHospital ? hospitalName : (destinationName || 'Emergency Location'),
      patientLat:      pLat,
      patientLng:      pLng,
      patientName:     hasPatientAndHospital ? patientName : undefined,
      hospitalLat:     hLat,
      hospitalLng:     hLng,
      hospitalName:    hasPatientAndHospital ? hospitalName : undefined,
      status:          'emergency',
      startTime:       now,
      routePolyline:   initialRoute,
    });

    // Notify admin dashboard
    emitToAll('session:started', {
      sessionId: session._id,
      driverId: driver._id,
      driverName: driver.name,
      driverId_str: driver.driverId,
      vehicleType: driver.authorizedVehicleType,
      destinationLat:  dLat,
      destinationLng:  dLng,
      destinationName: session.destinationName,
      patientLat: pLat,
      patientLng: pLng,
      patientName: session.patientName,
      hospitalLat: hLat,
      hospitalLng: hLng,
      hospitalName: session.hospitalName,
      destinationName: session.destinationName,
      routePolyline:   initialRoute,
      startTime: now.toISOString(),
      startedBy: 'admin'
    });

    res.status(201).json({
      success: true,
      message: 'Emergency session initialized by admin.',
      data: {
        session: {
          _id: session._id,
          status: session.status,
          startTime: session.startTime,
          destinationName: session.destinationName,
          patientName: session.patientName,
          hospitalName: session.hospitalName,
          vehicleType: session.vehicleType,
        },
      },
    });
  } catch (error) {
    console.error('adminStartEmergencySession error:', error);
    res.status(500).json({ success: false, message: 'Server error initializing session.' });
  }
};

module.exports = {
  getAllSessions,
  getActiveSessions,
  getSessionDetail,
  adminStartEmergencySession,
  adminStopSession,
  getAllAlerts,
  markAlertRead,
  markAllAlertsRead,
  getTriggerLogs,
};
