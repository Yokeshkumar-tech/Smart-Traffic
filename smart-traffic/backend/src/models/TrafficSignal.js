const mongoose = require('mongoose');

const trafficSignalSchema = new mongoose.Schema(
  {
    signalId: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true, // e.g. SIG-001
    },
    name: {
      type: String,
      trim: true, // e.g. "MG Road Junction"
    },
    latitude: {
      type: Number,
      required: true,
    },
    longitude: {
      type: Number,
      required: true,
    },
    mqttTopic: {
      type: String,
      required: true,
      // Format: traffic/signal/{signalId}
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    lastOverrideAt: {
      type: Date,
      default: null,
    },
    currentStatus: {
      type: String,
      enum: ['normal', 'overridden', 'cross-blocked', 'offline'],
      default: 'normal',
    },
    // Direction this signal controls traffic flow (degrees, 0=North, 90=East, 180=South, 270=West).
    // Used to determine if the ambulance is travelling the SAME direction as this signal (GREEN)
    // or CROSSING this signal perpendicularly (force RED so cross-traffic doesn't block the ambulance).
    // If null/undefined: signal is treated as on-path (GREEN) — safe default for backward compat.
    facingBearing: {
      type: Number,
      min: 0,
      max: 359,
      default: null,
    },
  },
  { timestamps: true }
);

// 2dsphere index for geo-proximity queries
trafficSignalSchema.index({ latitude: 1, longitude: 1 });

module.exports = mongoose.model('TrafficSignal', trafficSignalSchema);
