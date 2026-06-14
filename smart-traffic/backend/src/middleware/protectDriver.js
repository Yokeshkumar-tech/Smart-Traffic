const jwt = require('jsonwebtoken');
const Driver = require('../models/Driver');

const protectDriver = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Not authorized. No token provided.' });
    }

    const token = authHeader.split(' ')[1];

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      const message = err.name === 'TokenExpiredError' ? 'Session expired. Please log in again.' : 'Invalid token.';
      return res.status(401).json({ success: false, message });
    }

    if (decoded.role !== 'driver') {
      return res.status(403).json({ success: false, message: 'Access denied. Driver only.' });
    }

    const driver = await Driver.findById(decoded.id);
    if (!driver || driver.status !== 'active') {
      return res.status(401).json({ success: false, message: 'Driver account not found or inactive.' });
    }

    req.driver = driver;
    next();
  } catch (error) {
    console.error('protectDriver error:', error);
    res.status(500).json({ success: false, message: 'Server error in auth middleware.' });
  }
};

module.exports = protectDriver;
