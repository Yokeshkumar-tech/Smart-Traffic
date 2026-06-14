const express = require('express')
const router  = express.Router()
const { driverLogin,
        refreshAccessToken }             = require('../controllers/auth.controller')
const { startSession, updateGPS,
        stopSession, getActiveSession,
        getSession, updateIdleLocation }                     = require('../controllers/session.controller')
const protectDriver = require('../middleware/protectDriver')

// ── Auth (no JWT required) ─────────────────────────────────
router.post('/login',   driverLogin)
router.post('/refresh', refreshAccessToken)

// ── Session (driver JWT required) ──────────────────────────
router.post('/session/start',  protectDriver, startSession)
router.post('/session/gps',    protectDriver, updateGPS)
router.post('/session/stop',   protectDriver, stopSession)
router.get('/session/active',  protectDriver, getActiveSession)
router.get('/session/:id',     protectDriver, getSession)
router.post('/location',       protectDriver, updateIdleLocation)

module.exports = router

// ── SOS Panic endpoint ────────────────────────────────────────────────────────
const { emitToAll } = require('../socket/socket')
const Alert = require('../models/Alert')
const EmergencySession = require('../models/EmergencySession')

router.post('/sos', protectDriver, async (req, res) => {
  try {
    const { sessionId, lat, lng, message } = req.body
    const driver = req.driver

    // Create critical alert
    const alert = await Alert.create({
      type:     'delay',
      severity: 'critical',
      driver:   driver._id,
      session:  sessionId || null,
      message:  message || `🆘 SOS PANIC — Driver ${driver.name} (${driver.driverId}) needs immediate assistance!`,
      metadata: { lat, lng, sosTriggered: true, timestamp: new Date() },
    })

    // Broadcast to all admin dashboards immediately
    emitToAll('sos:panic', {
      driverId:   driver._id,
      driverName: driver.name,
      driverId_str: driver.driverId,
      vehicleType:  driver.authorizedVehicleType,
      sessionId,
      lat, lng,
      message: alert.message,
      alertId: alert._id,
      timestamp: new Date().toISOString(),
    })

    // If active session, mark as delayed
    if (sessionId) {
      await EmergencySession.findByIdAndUpdate(sessionId, { status: 'delayed' })
    }

    console.log(`🆘 SOS from driver ${driver.driverId}`)
    res.json({ success: true, message: 'SOS sent to control center', alertId: alert._id })
  } catch (e) {
    res.status(500).json({ success: false, message: 'SOS failed' })
  }
})
