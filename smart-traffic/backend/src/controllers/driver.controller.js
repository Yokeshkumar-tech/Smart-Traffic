const Driver = require('../models/Driver');
const { sendDriverCredentials } = require('../services/email.service');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

// ─── Generate unique Driver ID ────────────────────────────────────────────────
const generateDriverId = async () => {
  const count = await Driver.countDocuments();
  const padded = String(count + 1).padStart(4, '0');
  return `DRV-${padded}`;
};

// ─── Generate random secure password ─────────────────────────────────────────
const generatePassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789@#$';
  return Array.from({ length: 10 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
};

// ─── Create Driver ────────────────────────────────────────────────────────────

/**
 * POST /api/admin/drivers
 * Body: { name, email, phone, authorizedVehicleType }
 */
const createDriver = async (req, res) => {
  try {
    const { name, email, phone, authorizedVehicleType } = req.body;

    // Validate required fields
    if (!name || !email || !authorizedVehicleType) {
      return res.status(400).json({ success: false, message: 'Name, email, and vehicle type are required.' });
    }

    // Check for duplicate email
    const existing = await Driver.findOne({ email: email.toLowerCase() });
    if (existing) {
      return res.status(409).json({ success: false, message: 'A driver with this email already exists.' });
    }

    const driverId = await generateDriverId();
    const rawPassword = generatePassword();

    const driver = await Driver.create({
      driverId,
      name: name.trim(),
      email: email.toLowerCase().trim(),
      phone: phone?.trim(),
      password: rawPassword, // Will be hashed by pre-save hook

      authorizedVehicleType,
      createdBy: req.admin._id,
    });

    // Send credentials via email (non-blocking)
    sendDriverCredentials({
      name: driver.name,
      email: driver.email,
      driverId: driver.driverId,
      password: rawPassword,
    }).catch((err) => console.error('Email send error:', err));

    res.status(201).json({
      success: true,
      message: `Driver ${driver.driverId} created. Credentials sent to ${driver.email}.`,
      data: {
        id: driver._id,
        driverId: driver.driverId,
        name: driver.name,
        email: driver.email,
        authorizedVehicleType: driver.authorizedVehicleType,
        status: driver.status,
        createdAt: driver.createdAt,
      },
    });
  } catch (error) {
    console.error('createDriver error:', error);
    res.status(500).json({ 
      success: false, 
      message: error.message || 'Server error while creating driver.',
      error: error.errors // Include mongoose validation errors if any
    });
  }
};

// ─── Get All Drivers ──────────────────────────────────────────────────────────

/**
 * GET /api/admin/drivers
 * Query: ?status=active&vehicleType=ambulance&page=1&limit=20
 */
const getAllDrivers = async (req, res) => {
  try {
    const { status, vehicleType, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (vehicleType) filter.authorizedVehicleType = vehicleType;

    const total = await Driver.countDocuments(filter);
    const drivers = await Driver.find(filter)
      .select('-password')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    res.status(200).json({
      success: true,
      data: { drivers, total, page: parseInt(page), pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('getAllDrivers error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Get Single Driver ────────────────────────────────────────────────────────

/**
 * GET /api/admin/drivers/:id
 */
const getDriver = async (req, res) => {
  try {
    const driver = await Driver.findById(req.params.id).select('-password');
    if (!driver) {
      return res.status(404).json({ success: false, message: 'Driver not found.' });
    }
    res.status(200).json({ success: true, data: driver });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Update Driver Status ─────────────────────────────────────────────────────

/**
 * PATCH /api/admin/drivers/:id/status
 * Body: { status: 'active' | 'inactive' }
 */
const updateDriverStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['active', 'inactive'].includes(status)) {
      return res.status(400).json({ success: false, message: "Status must be 'active' or 'inactive'." });
    }

    const driver = await Driver.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true, select: '-password' }
    );

    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found.' });

    res.status(200).json({ success: true, message: `Driver status updated to ${status}.`, data: driver });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Delete Driver ────────────────────────────────────────────────────────────

/**
 * DELETE /api/admin/drivers/:id
 */
const deleteDriver = async (req, res) => {
  try {
    const driver = await Driver.findById(req.params.id);
    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found.' });



    await driver.deleteOne();
    res.status(200).json({ success: true, message: `Driver ${driver.driverId} deleted.` });
  } catch (error) {
    console.error('deleteDriver error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { createDriver, getAllDrivers, getDriver, updateDriverStatus, deleteDriver };
