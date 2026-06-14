const express = require('express')
const router  = express.Router()
const { adminLogin }                      = require('../controllers/auth.controller')
const { createDriver, getAllDrivers,
        getDriver, updateDriverStatus,
        deleteDriver }                    = require('../controllers/driver.controller')
const { getAllSessions, getActiveSessions,
        getSessionDetail, adminStopSession,
        adminStartEmergencySession,
        getAllAlerts, markAlertRead,
        markAllAlertsRead, getTriggerLogs }= require('../controllers/admin.session.controller')
const { createSignal, getAllSignals,
        updateSignal, deleteSignal }      = require('../controllers/signal.controller')
const protectAdmin  = require('../middleware/protectAdmin')

const { getAnalyticsReport }        = require('../services/analytics.service')
const { getCityImpactSummary }      = require('../services/impact.service')
const EmergencySession              = require('../models/EmergencySession')

// ── Public ────────────────────────────────────────────────────────────────────
router.post('/login', adminLogin)

// ── Protected ─────────────────────────────────────────────────────────────────
router.use(protectAdmin)

// Drivers
router.post('/drivers',              createDriver)
router.get('/drivers',               getAllDrivers)
router.get('/drivers/:id',           getDriver)
router.patch('/drivers/:id/status',  updateDriverStatus)
router.delete('/drivers/:id',        deleteDriver)

// Sessions
router.post('/sessions/start',       adminStartEmergencySession)
router.get('/sessions',              getAllSessions)
router.get('/sessions/active',       getActiveSessions)
router.get('/sessions/:id',          getSessionDetail)
router.post('/sessions/:id/stop',    adminStopSession)

// ── Session Replay — HACKATHON FEATURE ───────────────────────────────────────
// Returns full GPS history for map replay animation in admin dashboard
router.get('/sessions/:id/replay', async (req, res) => {
  try {
    const session = await EmergencySession
      .findById(req.params.id)
      .populate('driver', 'name driverId authorizedVehicleType')

    if (!session) return res.status(404).json({ success: false, message: 'Session not found' })

    // Only return the fields needed for replay — keep payload small
    res.json({
      success: true,
      data: {
        sessionId:      session._id,
        driver:         session.driver,
        vehicleType:    session.vehicleType,
        status:         session.status,
        startTime:      session.startTime,
        endTime:        session.endTime,
        destinationLat: session.destinationLat,
        destinationLng: session.destinationLng,
        destinationName:session.destinationName,
        timeSavedSeconds:      session.timeSavedSeconds,
        actualDurationSeconds: session.actualDurationSeconds,
        normalTrafficEtaSeconds: session.normalTrafficEtaSeconds,
        signalsClearedCount:   session.signalsClearedCount,
        peakSpeedKmh:          session.peakSpeedKmh,
        // GPS trail — each point has lat, lng, speed, timestamp
        gpsHistory: session.gpsHistory,
      }
    })
  } catch (e) {
    res.status(500).json({ success: false, message: e.message })
  }
})

// Alerts
router.get('/alerts',                getAllAlerts)
router.patch('/alerts/:id/read',     markAlertRead)
router.post('/alerts/mark-all-read', markAllAlertsRead)

// Signals
router.post('/signals',              createSignal)
router.get('/signals',               getAllSignals)
router.put('/signals/:id',           updateSignal)
router.delete('/signals/:id',        deleteSignal)

// Trigger logs
router.get('/trigger-logs',          getTriggerLogs)

// Analytics
router.get('/analytics', async (req, res) => {
  try {
    const [report, impact] = await Promise.all([
      getAnalyticsReport(),
      getCityImpactSummary(),
    ])
    res.json({ success: true, data: { ...report, cityImpact: impact } })
  } catch (e) {
    res.status(500).json({ success: false, message: e.message })
  }
})

module.exports = router
