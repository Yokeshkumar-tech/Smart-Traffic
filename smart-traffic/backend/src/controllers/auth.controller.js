/**
 * auth.controller.js
 * Single-step driver login — credentials only, no face verification.
 */

const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const Driver = require('../models/Driver');

// ─── Token Generators ─────────────────────────────────────────────────────────

const generateToken = (payload) =>
  jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '15m' });

const generateRefreshToken = (payload) =>
  jwt.sign(payload, process.env.JWT_REFRESH_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  });

// ─── Admin Login ──────────────────────────────────────────────────────────────

const adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ success: false, message: 'Email and password required.' });

    const admin = await Admin.findOne({ email: email.toLowerCase() }).select('+password');
    if (!admin || !admin.isActive)
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });

    const isMatch = await admin.comparePassword(password);
    if (!isMatch)
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });

    const tokenPayload = { id: admin._id, role: admin.role };

    res.status(200).json({
      success: true,
      message: 'Login successful.',
      data: {
        accessToken: generateToken(tokenPayload),
        refreshToken: generateRefreshToken(tokenPayload),
        admin: { id: admin._id, name: admin.name, email: admin.email, role: admin.role },
      },
    });
  } catch (error) {
    console.error('adminLogin error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Driver Login (Credentials → Full JWT) ───────────────────────────────────

const driverLogin = async (req, res) => {
  try {
    const { driverId, password } = req.body;
    if (!driverId || !password)
      return res.status(400).json({ success: false, message: 'Driver ID and password required.' });

    const driver = await Driver.findOne({ driverId: driverId.toUpperCase() }).select('+password');
    if (!driver || driver.status !== 'active')
      return res.status(401).json({ success: false, message: 'Invalid credentials or account inactive.' });

    const isMatch = await driver.comparePassword(password);
    if (!isMatch)
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });

    // Update first login flag
    if (driver.isFirstLogin) {
      driver.isFirstLogin = false;
      await driver.save();
    }

    const tokenPayload = { id: driver._id, driverId: driver.driverId, role: 'driver' };

    res.status(200).json({
      success: true,
      message: 'Login successful. Welcome!',
      data: {
        accessToken: generateToken(tokenPayload),
        refreshToken: generateRefreshToken(tokenPayload),
        driver: {
          id: driver._id,
          driverId: driver.driverId,
          name: driver.name,
          vehicleType: driver.authorizedVehicleType,
          isFirstLogin: false,
        },
      },
    });
  } catch (error) {
    console.error('driverLogin error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── Refresh Token ────────────────────────────────────────────────────────────

const refreshAccessToken = async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken)
      return res.status(400).json({ success: false, message: 'Refresh token required.' });

    let decoded;
    try {
      decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    } catch {
      return res.status(401).json({ success: false, message: 'Invalid or expired refresh token.' });
    }

    const newAccessToken = generateToken({
      id: decoded.id,
      role: decoded.role,
      driverId: decoded.driverId,
    });

    res.status(200).json({ success: true, data: { accessToken: newAccessToken } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { adminLogin, driverLogin, refreshAccessToken };
