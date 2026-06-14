const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const path = require('path');

const app = express();

// ─── Security Middleware ──────────────────────────────────────────────────────
app.use(helmet());

app.use(cors({
  origin: true, // Allow all origins — required for Expo mobile app on LAN
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// ─── Rate Limiting ─────────────────────────────────────────────────────────────
// IMPORTANT: Three separate limiters with very different purposes.
//
// authLimiter   → login only. Strict: 20 attempts per 15min.
// gpsLimiter    → session/gps heartbeat. 1 ping/4s × 60min = 900 pings/session.
//                 Set to 1200 to give full headroom for a 1-hour session.
// adminLimiter  → admin dashboard API calls. Generous but not unlimited.
//
// OLD BUG: authLimiter was applied to ALL /api/driver/* routes including
// session/gps and session/stop. Heartbeat hits 20 req/min easily →
// "Too many login attempts" after ~1-2 minutes of active session.

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  message: { success: false, message: 'Too many requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Only for login / token refresh
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, message: 'Too many login attempts. Try again in 15 minutes.' },
});

// For GPS pings, session start/stop, SOS — must never block operational traffic
const gpsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1200, // 1 ping/4s × 60min session = 900 pings. 1200 gives full headroom.
  message: { success: false, message: 'GPS rate limit reached. Please contact support.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// For admin dashboard reads/writes
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { success: false, message: 'Too many requests. Please try again later.' },
});

app.use(globalLimiter);

// ─── Body Parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── Logging ──────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}


// ─── Routes ───────────────────────────────────────────────────────────────────
// Load route files
const adminRoutes  = require('./routes/admin.routes');
const driverRoutes = require('./routes/driver.routes');

// Admin dashboard — moderate limiter
app.use('/api/admin', adminLimiter, adminRoutes);

// Driver auth endpoints — strict limiter (login, refresh)
app.use('/api/driver/login',       authLimiter, driverRoutes);
app.use('/api/driver/refresh',     authLimiter, driverRoutes);

// Driver operational endpoints — generous limiter (GPS pings, stop, SOS)
// These fire every 4s during an active session — they MUST NOT be rate-limited strictly
app.use('/api/driver', gpsLimiter, driverRoutes);

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Smart Traffic API is running',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV,
  });
});

// ─── 404 Handler ──────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found.` });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal server error.',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

module.exports = app;
