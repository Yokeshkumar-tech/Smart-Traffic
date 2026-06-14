/**
 * seed.js — Hackathon Demo Data
 * Run: node src/scripts/seed.js
 *
 * Creates realistic completed sessions so the dashboard shows real numbers:
 *   "X minutes saved  ·  Y signals cleared  ·  Z% faster"
 */

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Admin = require('../models/Admin');
const Driver = require('../models/Driver');
const TrafficSignal = require('../models/TrafficSignal');
const EmergencySession = require('../models/EmergencySession');
const Alert = require('../models/Alert');
const TriggerLog = require('../models/TriggerLog');

// Real Coimbatore junctions
// facingBearing = direction traffic flows THROUGH this signal (degrees: 0=N, 90=E, 180=S, 270=W)
// Coimbatore road orientations:
//   Gandhipuram area runs roughly E-W (NH544) → bearing 90 (eastbound)
//   RS Puram / Race Course runs N-S → bearing 0 (northbound)
//   Peelamedu / Singanallur on Avinashi Rd (E-W) → bearing 90
//   Saibaba Colony on Mettupalayam Rd (NW-SE) → bearing 45
const SIGNALS = [
  // Theni - Cumbum Road Route (Allinagar to Annanji)
  { signalId: 'SIG-THN-001', name: 'Theni Central Junction', latitude: 10.0125, longitude: 77.4770, facingBearing: 45 },
  { signalId: 'SIG-THN-002', name: 'District Court Junction', latitude: 10.0245, longitude: 77.4825, facingBearing: 45 },
  { signalId: 'SIG-THN-003', name: 'Annanji Road Junction', latitude: 10.0330, longitude: 77.4855, facingBearing: 45 },
  { signalId: 'SIG-THN-004', name: 'Cumbum Road Intersection', latitude: 10.0215, longitude: 77.4810, facingBearing: 45 },
  // New specific coordinates
  { signalId: 'SIG-THN-005', name: 'Theni Junc - West', latitude: 10.014901, longitude: 77.480941, facingBearing: 90 },
  { signalId: 'SIG-THN-006', name: 'Theni Junc - East', latitude: 10.014588, longitude: 77.482648, facingBearing: 270 },
  { signalId: 'SIG-THN-007', name: 'Theni Junc - Center', latitude: 10.014818, longitude: 77.482209, facingBearing: 0 },
  { signalId: 'SIG-THN-008', name: 'Theni Junc - NW', latitude: 10.015028, longitude: 77.480456, facingBearing: 90 },
  { signalId: 'SIG-THN-009', name: 'Theni Junc - North Corner', latitude: 10.015075, longitude: 77.480562, facingBearing: 180 },
];

const DRIVERS = [
  { driverId: 'DRV-001', name: 'Arjun Mehta', type: 'ambulance', email: 'arjun@demo.com' },
  { driverId: 'DRV-002', name: 'Priya Nair', type: 'ambulance', email: 'priya@demo.com' },
  { driverId: 'DRV-003', name: 'Ravi Kumar', type: 'fire', email: 'ravi@demo.com' },
  { driverId: 'DRV-004', name: 'Sunita Sharma', type: 'fire', email: 'sunita@demo.com' },
  { driverId: 'DRV-005', name: 'Karthik Raja', type: 'police', email: 'karthik@demo.com' },
  { driverId: 'DRV-006', name: 'Deepa Venkat', type: 'police', email: 'deepa@demo.com' },
];

const DESTINATIONS = [
  { name: 'Theni Govt Hospital', lat: 10.0150, lng: 77.4780 },
  { name: 'Annanji Medical Center', lat: 10.0380, lng: 77.4885 },
];

const NORMAL_SPEEDS = { ambulance: 38, fire: 35, police: 45 };
const OVERRIDE_SPEEDS = { ambulance: 62, fire: 58, police: 70 };

const rand = (a, b) => Math.random() * (b - a) + a;
const randInt = (a, b) => Math.floor(rand(a, b));
const pick = arr => arr[randInt(0, arr.length)];

const makeGPSHistory = (sLat, sLng, dLat, dLng, durS, spd) => {
  const steps = Math.floor(durS / 3);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const f = i / steps;
    return {
      lat: sLat + (dLat - sLat) * f + rand(-0.0004, 0.0004),
      lng: sLng + (dLng - sLng) * f + rand(-0.0004, 0.0004),
      speed: i === 0 || i === steps ? 0 : Math.max(0, spd + rand(-8, 8)),
      timestamp: new Date(Date.now() - (steps - i) * 3000),
    };
  });
};

async function seed() {
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/smartTraffic');
  console.log('✅ MongoDB connected');

  await Promise.all([Admin, Driver, TrafficSignal, EmergencySession, Alert, TriggerLog]
    .map(M => M.deleteMany({})));
  console.log('🗑️  Cleared collections');

  // Admin
  await Admin.create({
    name: 'System Admin',
    email: 'admin@smarttraffic.in',
    password: 'Admin@123',
    isActive: true,
  });
  console.log('👤 Admin  → admin@smarttraffic.in / Admin@123');

  // Signals
  const signals = await TrafficSignal.insertMany(
    SIGNALS.map(s => ({ ...s, mqttTopic: `traffic/signal/${s.signalId}`, isActive: true }))
  );
  console.log(`🚦 ${signals.length} signals`);

  // Drivers
  const drivers = [];
  for (const d of DRIVERS) {
    try {
      const driver = await Driver.create({
        driverId: d.driverId,
        name: d.name,
        email: d.email,
        authorizedVehicleType: d.type,
        password: 'Driver@123',
        phone: `+91 98${randInt(10, 99)} ${randInt(10000, 99999)}`,
        status: 'active',
      });
      drivers.push(driver);
    } catch (err) {
      console.error(`❌ Failed to create driver ${d.name}:`, err.message);
    }
  }
  console.log(`🚑 ${drivers.length} drivers  (password: Driver@123)`);

  // Sessions — 3 to 5 per day for last 7 days
  let totalSessions = 0, totalTimeSaved = 0, totalSignals = 0;

  for (let day = 6; day >= 0; day--) {
    for (let i = 0; i < randInt(3, 6); i++) {
      const driver = pick(drivers);
      const dest = pick(DESTINATIONS);
      const vtype = driver.authorizedVehicleType;
      const sLat = 10.015 + rand(-0.005, 0.005);
      const sLng = 77.475 + rand(-0.005, 0.005);
      const distM = rand(600, 4200);
      const roadM = distM * 1.35;
      const nSpd = (NORMAL_SPEEDS[vtype] * 1000) / 3600;
      const normalS = Math.ceil(roadM / nSpd);
      const actualS = Math.ceil(normalS * rand(0.52, 0.78));
      const savedS = normalS - actualS;
      const sigClr = randInt(2, 7);
      const peak = OVERRIDE_SPEEDS[vtype] + rand(-4, 8);

      const start = new Date();
      start.setDate(start.getDate() - day);
      start.setHours(randInt(5, 23), randInt(0, 59), 0, 0);
      const end = new Date(start.getTime() + actualS * 1000);

      const session = await EmergencySession.create({
        driver: driver._id, vehicleType: vtype,
        destinationLat: dest.lat, destinationLng: dest.lng, destinationName: dest.name,
        currentLat: dest.lat, currentLng: dest.lng, speed: 0,
        status: 'completed', startTime: start, endTime: end,
        expectedArrivalTime: end, lastUpdated: end,
        timeSavedSeconds: Math.round(savedS),
        signalsClearedCount: sigClr,
        peakSpeedKmh: Math.round(peak),
        actualDurationSeconds: Math.round(actualS),
        normalTrafficEtaSeconds: Math.round(normalS),
        gpsHistory: makeGPSHistory(sLat, sLng, dest.lat, dest.lng, actualS, OVERRIDE_SPEEDS[vtype]),
      });

      // TriggerLogs
      for (let t = 0; t < sigClr; t++) {
        await TriggerLog.create({
          driver: driver._id, session: session._id,
          signalId: pick(signals).signalId,
          eta: randInt(8, 32), overrideDuration: randInt(16, 55),
          action: 'GREEN', success: true,
          triggerTime: new Date(start.getTime() + t * rand(15000, 55000)),
        });
      }

      totalSessions++; totalTimeSaved += savedS; totalSignals += sigClr;
    }
  }

  // A few alerts
  const allSessions = await EmergencySession.find().limit(4);
  for (const s of allSessions) {
    await Alert.create({
      type: 'delay', severity: 'high',
      driver: s.driver, session: s._id,
      message: `Slight delay detected on route to ${s.destinationName}`,
      read: true, createdAt: s.startTime,
    });
  }

  const pctFaster = Math.round((totalTimeSaved / totalSessions / 120) * 100); // rough
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  WHAT JUDGES WILL SEE ON DASHBOARD');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`  Sessions    : ${totalSessions}`);
  console.log(`  Time saved  : ${Math.round(totalTimeSaved / 60)} minutes`);
  console.log(`  Signals     : ${totalSignals} cleared`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  admin@smarttraffic.in / Admin@123');
  console.log('  arjun@demo.com        / Driver@123\n');

  await mongoose.disconnect();
  console.log('✅ Seed complete');
}

seed().catch(e => { console.error(e); process.exit(1); });
