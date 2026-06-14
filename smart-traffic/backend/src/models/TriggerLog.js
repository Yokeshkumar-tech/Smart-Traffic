const mongoose = require('mongoose');

const triggerLogSchema = new mongoose.Schema(
  {
    driver: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver',
      required: true,
    },
    session: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmergencySession',
    },
    signalId: {
      type: String,
      required: true,
    },
    eta: {
      type: Number, // seconds until vehicle reaches signal
    },
    overrideDuration: {
      type: Number, // seconds the signal was overridden
    },
    action: {
      type: String,
      enum: ['GREEN', 'STOP', 'REVERT', 'RED_OVERRIDE'],
      default: 'GREEN',
    },
    success: {
      type: Boolean,
      default: true,
    },
    triggerTime: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: false }
);

triggerLogSchema.index({ driver: 1, triggerTime: -1 });
triggerLogSchema.index({ signalId: 1 });

module.exports = mongoose.model('TriggerLog', triggerLogSchema);
