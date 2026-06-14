const mongoose = require('mongoose');
const TrafficSignal = require('./src/models/TrafficSignal');
require('dotenv').config();

const signals = [
  {
    signalId: 'SIG-THN-001',
    name: 'Theni New Bus Stand Junction',
    latitude: 10.0118,
    longitude: 77.4764,
    mqttTopic: 'traffic/signal/SIG-THN-001',
    facingBearing: 0 // North-South
  },
  {
    signalId: 'SIG-THN-002',
    name: 'Old Bus Stand Junction',
    latitude: 10.0094,
    longitude: 77.4801,
    mqttTopic: 'traffic/signal/SIG-THN-002',
    facingBearing: 90 // East-West
  },
  {
    signalId: 'SIG-THN-003',
    name: 'Forest Road Junction',
    latitude: 10.0142,
    longitude: 77.4815,
    mqttTopic: 'traffic/signal/SIG-THN-003',
    facingBearing: 45 // Diagonal
  },
  {
    signalId: 'SIG-THN-004',
    name: 'Cumbum Road Intersection',
    latitude: 10.0048,
    longitude: 77.4752,
    mqttTopic: 'traffic/signal/SIG-THN-004',
    facingBearing: 180 // South-North
  },
  {
    signalId: 'SIG-THN-005',
    name: 'Madurai Road Bypass',
    latitude: 10.0102,
    longitude: 77.4855,
    mqttTopic: 'traffic/signal/SIG-THN-005',
    facingBearing: 270 // West-East
  },
  {
    signalId: 'SIG-THN-006',
    name: 'Nehru Statue Junction',
    latitude: 10.0085,
    longitude: 77.4780,
    mqttTopic: 'traffic/signal/SIG-THN-006',
    facingBearing: 0
  },
  {
    signalId: 'SIG-THN-007',
    name: 'Forest Road - Hospital Junction',
    latitude: 10.0152,
    longitude: 77.4825,
    mqttTopic: 'traffic/signal/SIG-THN-007',
    facingBearing: 45 // Diagonal road flow
  },
  {
    signalId: 'SIG-THN-008',
    name: 'New Custom Signal',
    latitude: 10.040077,
    longitude: 77.487401,
    mqttTopic: 'traffic/signal/SIG-THN-008',
    facingBearing: null
  }
];

const seed = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/smartTraffic');
    console.log('Connected to MongoDB');

    for (const s of signals) {
      await TrafficSignal.findOneAndUpdate(
        { signalId: s.signalId },
        s,
        { upsert: true, new: true }
      );
      console.log(`Seeded signal: ${s.name}`);
    }

    console.log('Theni signals seeded successfully!');
    process.exit(0);
  } catch (err) {
    console.error('Seeding failed:', err);
    process.exit(1);
  }
};

seed();
