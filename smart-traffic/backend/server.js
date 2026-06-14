require('dotenv').config();
const http = require('http');
const app = require('./src/app');
const connectDB = require('./src/config/db');
const { connectMQTT } = require('./src/config/mqtt');
const { verifyEmailConnection } = require('./src/config/email');
const { setupSocket } = require('./src/socket/socket');

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  // 1. Connect MongoDB
  await connectDB();

  // 2. Create HTTP server (needed for Socket.IO)
  const server = http.createServer(app);

  // 3. Initialize Socket.IO
  setupSocket(server);
  console.log('✅ Socket.IO initialized');

  // 4. Connect MQTT broker
  connectMQTT();

  // 5. Verify email service
  await verifyEmailConnection();

  // 6. Start listening
  server.listen(PORT, () => {
    console.log(`\n🚦 Smart Traffic Backend running on port ${PORT}`);
    console.log(`📡 Environment: ${process.env.NODE_ENV}`);
    console.log(`🔗 Health check: http://localhost:${PORT}/health\n`);
  });

  // ─── Graceful Shutdown ──────────────────────────────────────────────────────
  const shutdown = async (signal) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);
    server.close(() => {
      console.log('HTTP server closed.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Promise Rejection:', reason);
  });
};

startServer();
