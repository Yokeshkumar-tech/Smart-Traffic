/**
 * signal.controller.js
 * Admin endpoints to register + manage traffic signals (ESP32 devices).
 */

const TrafficSignal = require('../models/TrafficSignal');

/**
 * POST /api/admin/signals
 * Body: { signalId, name, latitude, longitude }
 * mqttTopic is auto-generated as "traffic/signal/{signalId}"
 */
const createSignal = async (req, res) => {
  try {
    const { signalId, name, latitude, longitude, facingBearing } = req.body;

    if (!signalId || !latitude || !longitude) {
      return res.status(400).json({ success: false, message: 'signalId, latitude, and longitude are required.' });
    }

    const existing = await TrafficSignal.findOne({ signalId: signalId.toUpperCase() });
    if (existing) {
      return res.status(409).json({ success: false, message: `Signal ${signalId} already exists.` });
    }

    const signal = await TrafficSignal.create({
      signalId: signalId.toUpperCase(),
      name: name || signalId,
      latitude:      parseFloat(latitude),
      longitude:     parseFloat(longitude),
      facingBearing: facingBearing != null ? parseFloat(facingBearing) : null,
      mqttTopic: `traffic/signal/${signalId.toUpperCase()}`,
    });

    res.status(201).json({ success: true, message: 'Signal registered.', data: signal });
  } catch (error) {
    console.error('createSignal error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/signals
 */
const getAllSignals = async (req, res) => {
  try {
    const signals = await TrafficSignal.find().sort({ signalId: 1 });
    res.status(200).json({ success: true, data: { signals } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/admin/signals/:id
 */
const updateSignal = async (req, res) => {
  try {
    const { name, latitude, longitude, isActive, facingBearing } = req.body;
    const signal = await TrafficSignal.findByIdAndUpdate(
      req.params.id,
      { name, latitude, longitude, isActive,
        facingBearing: facingBearing != null ? parseFloat(facingBearing) : null },
      { new: true, runValidators: true }
    );

    if (!signal) return res.status(404).json({ success: false, message: 'Signal not found.' });
    res.status(200).json({ success: true, data: signal });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * DELETE /api/admin/signals/:id
 */
const deleteSignal = async (req, res) => {
  try {
    const signal = await TrafficSignal.findByIdAndDelete(req.params.id);
    if (!signal) return res.status(404).json({ success: false, message: 'Signal not found.' });
    res.status(200).json({ success: true, message: `Signal ${signal.signalId} deleted.` });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { createSignal, getAllSignals, updateSignal, deleteSignal };
