const mongoose = require('mongoose');

const emergencySessionSchema = new mongoose.Schema(
  {
    driver: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver',
      required: true,
    },
    vehicleType: {
      type: String,
      enum: ['ambulance', 'fire', 'police'],
    },
    destinationLat: {
      type: Number,
      required: false, // Make optional for backwards compat
    },
    destinationLng: {
      type: Number,
      required: false,
    },
    destinationName: {
      type: String, // Human-readable label
      default: 'Destination',
    },
    patientLat: { type: Number },
    patientLng: { type: Number },
    patientName: { type: String, default: 'Patient Location' },
    hospitalLat: { type: Number },
    hospitalLng: { type: Number },
    hospitalName: { type: String, default: 'Hospital' },
    currentLat: {
      type: Number,
      default: null,
    },
    currentLng: {
      type: Number,
      default: null,
    },
    speed: {
      type: Number, // km/h
      default: 0,
    },
    status: {
      type: String,
      enum: ['idle', 'emergency', 'completed', 'delayed', 'gps-lost'],
      default: 'idle',
    },
    startTime: {
      type: Date,
      default: null,
    },
    endTime: {
      type: Date,
      default: null,
    },
    expectedArrivalTime: {
      type: Date,
      default: null,
    },
    lastUpdated: {
      type: Date,
      default: null,
    },
    currentPhase: {
      type: Number,
      default: 1, // 1: Driver -> Pickup, 2: Pickup -> Destination
    },
    // ── Analytics fields ─────────────────────────────────────────────────────
    timeSavedSeconds: {
      type: Number,
      default: null,   // Calculated on session complete: actual vs estimated normal travel time
    },
    signalsClearedCount: {
      type: Number,
      default: 0,      // How many signals were overridden during this session
    },
    peakSpeedKmh: {
      type: Number,
      default: 0,
    },
    actualDurationSeconds: {
      type: Number,
      default: null,   // endTime - startTime in seconds
    },
    normalTrafficEtaSeconds: {
      type: Number,
      default: null,   // Estimated time without signal override (for comparison)
    },

    // ── Congestion metrics ──────────────────────────────────────────────────
    avgCongestionRatio: {
      type: Number,
      default: null,  // Average congestion across all signals on route
    },
    congestionProfile: [
      {
        signalId:        String,
        congestionLevel: String,   // Free / Light / Moderate / Heavy
        slowdownFactor:  Number,   // e.g. 3.2 = 3.2x slower than normal
        delaySeconds:    Number,   // seconds saved by overriding this signal
        timestamp:       { type: Date, default: Date.now },
      }
    ],

    // GPS trail for map replay
    gpsHistory: [
      {
        lat: Number,
        lng: Number,
        speed: Number,
        timestamp: { type: Date, default: Date.now },
      },
    ],

    // ORS road polyline — fetched once at session start (vehicle position → destination).
    // Stored here so:
    //   1. Corridor service reads it without hitting ORS on every GPS ping
    //   2. Admin dashboard receives it via WebSocket and renders the real road route
    //   3. Session replay can show the planned path alongside the GPS trail
    routePolyline: [
      { lat: Number, lng: Number }
    ],
    phase1Polyline: [
      { lat: Number, lng: Number }
    ],
    phase2Polyline: [
      { lat: Number, lng: Number }
    ],
  },
  { timestamps: true }
);

// Index for efficient active session queries
emergencySessionSchema.index({ driver: 1, status: 1 });
emergencySessionSchema.index({ status: 1 });

module.exports = mongoose.model('EmergencySession', emergencySessionSchema);
