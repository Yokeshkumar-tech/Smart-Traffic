const { Server } = require('socket.io');

let io = null;

const setupSocket = (httpServer) => {
  io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || 'http://localhost:5173',
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  io.on('connection', (socket) => {
    console.log(`🔌 Socket connected: ${socket.id}`);

    // Admin joins their room
    socket.on('admin:join', (adminId) => {
      socket.join(`admin:${adminId}`);
      console.log(`👤 Admin ${adminId} joined socket room`);
    });

    // Admin manually stops an emergency session
    socket.on('admin:stop', async ({ sessionId }) => {
      try {
        const EmergencySession = require('../models/EmergencySession');
        const session = await EmergencySession.findById(sessionId);
        if (session && session.status === 'emergency') {
          session.status = 'completed';
          session.endTime = new Date();
          await session.save();

          // Publish MQTT stop command
          const { getMQTTClient } = require('../config/mqtt');
          const mqttClient = getMQTTClient();
          if (mqttClient?.connected) {
            mqttClient.publish(
              `traffic/emergency/stop`,
              JSON.stringify({ action: 'STOP', sessionId }),
              { qos: 1 }
            );
          }

          io.emit('session:stopped', { sessionId, status: 'completed', stoppedBy: 'admin' });
          console.log(`🛑 Session ${sessionId} stopped by admin`);
        }
      } catch (err) {
        console.error('admin:stop error:', err);
      }
    });

    socket.on('disconnect', (reason) => {
      console.log(`🔌 Socket disconnected: ${socket.id} (${reason})`);
    });
  });

  // Store globally so services can emit events
  global.io = io;

  return io;
};

/**
 * Helper: emit event to all connected clients
 * Use this from any service: emitToAll('alert:delay', { ... })
 */
const emitToAll = (event, data) => {
  if (io) {
    io.emit(event, data);
  }
};

/**
 * Helper: emit event to a specific room
 */
const emitToRoom = (room, event, data) => {
  if (io) {
    io.to(room).emit(event, data);
  }
};

module.exports = { setupSocket, emitToAll, emitToRoom };
