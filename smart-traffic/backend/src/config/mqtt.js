const mqtt = require('mqtt');

let client = null;

const connectMQTT = () => {
  const options = {
    username: process.env.MQTT_USERNAME,
    password: process.env.MQTT_PASSWORD,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
    clientId: `smart_traffic_backend_${Date.now()}`,
    clean: true,
  };

  client = mqtt.connect(process.env.MQTT_BROKER_URL, options);

  client.on('connect', () => {
    console.log('✅ MQTT Broker Connected');
    // Subscribe to status topics from ESP32 devices
    client.subscribe('traffic/signal/+/status', { qos: 1 }, (err) => {
      if (err) console.error('❌ MQTT subscribe error:', err);
    });
  });

  client.on('error', (err) => {
    console.error('❌ MQTT Error:', err.message);
  });

  client.on('offline', () => {
    console.warn('⚠️  MQTT client offline');
  });

  client.on('reconnect', () => {
    console.log('🔄 MQTT reconnecting...');
  });

  client.on('message', (topic, message) => {
    // Handle status messages from ESP32 devices
    console.log(`📡 MQTT [${topic}]: ${message.toString()}`);
  });

  return client;
};

const getMQTTClient = () => {
  if (!client || !client.connected) {
    console.warn('⚠️  MQTT client not connected');
  }
  return client;
};

module.exports = { connectMQTT, getMQTTClient };
