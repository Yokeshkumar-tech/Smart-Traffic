# ESP32 Hardware Setup Guide

## Bill of Materials (per signal junction)

| Component | Qty | Notes |
|---|---|---|
| ESP32 DevKit V1 | 1 | Any ESP32 board works |
| 3-Channel Relay Module | 1 | 5V, active-low preferred |
| 12V LED Traffic Light Module | 1 | Or 3 separate LED bulbs |
| 12V DC Power Supply | 1 | 2A minimum |
| 5V DC Buck Converter | 1 | Power ESP32 from 12V rail |
| Jumper wires | ~10 | Male-to-female |
| Enclosure box (IP65) | 1 | Weatherproof outdoor use |

---

## Wiring Diagram

```
12V DC Supply
    │
    ├──→ Buck Converter (5V out) ──→ ESP32 VIN + GND
    │
    └──→ Relay COM (Common) for all 3 relays

ESP32 GPIO 25 ──→ Relay IN1 (Normally Open) ──→ RED    light 12V+
ESP32 GPIO 26 ──→ Relay IN2 (Normally Open) ──→ YELLOW light 12V+
ESP32 GPIO 27 ──→ Relay IN3 (Normally Open) ──→ GREEN  light 12V+

All traffic light 12V- (negative) → GND

ESP32 GND ←──→ Relay Module GND
ESP32 3.3V or 5V ──→ Relay Module VCC
```

---

## Arduino IDE Setup

### 1. Install ESP32 Board
In Arduino IDE → Preferences → Additional Board Manager URLs:
```
https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
```
Then: Tools → Board → Boards Manager → search "esp32" → Install

### 2. Install Libraries
Tools → Manage Libraries:
- **PubSubClient** by Nick O'Leary (v2.8+)
- **ArduinoJson** by Benoit Blanchon (v6.x)

### 3. Select Board
Tools → Board → ESP32 Arduino → **ESP32 Dev Module**

### 4. Configure before flashing
Edit `SmartTrafficSignal.ino`:
```cpp
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* MQTT_BROKER   = "your-mqtt-broker-ip";
const char* SIGNAL_ID     = "SIG-001";  // Unique per device: SIG-001, SIG-002...
```

### 5. Flash
Tools → Port → select ESP32 COM port
Upload (Ctrl+U)

---

## MQTT Topic Summary

| Topic | Direction | Purpose |
|---|---|---|
| `traffic/signal/SIG-001` | Backend → ESP32 | Override commands |
| `traffic/signal/SIG-001/status` | ESP32 → Backend | Device heartbeat/state |
| `traffic/emergency/stop` | Backend → ESP32 | Global stop all signals |
| `traffic/heartbeat` | Backend → ESP32 | Keep-alive from backend |

---

## Registering Signals in Backend

After flashing, register each ESP32 in the backend:

```bash
curl -X POST http://localhost:5000/api/admin/signals \
  -H "Authorization: Bearer YOUR_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "signalId": "SIG-001",
    "name": "MG Road Junction",
    "latitude": 12.9716,
    "longitude": 77.5946
  }'
```

The backend auto-sets `mqttTopic: "traffic/signal/SIG-001"`.

---

## Testing the Signal

**Test GREEN override via MQTT:**
```bash
# Using mosquitto_pub
mosquitto_pub -h broker.hivemq.com \
  -t "traffic/signal/SIG-001" \
  -m '{"action":"GREEN","duration":15,"eta":10,"sessionId":"test"}'

# Test global stop
mosquitto_pub -h broker.hivemq.com \
  -t "traffic/emergency/stop" \
  -m '{"action":"STOP","sessionId":"test"}'
```

**Monitor ESP32 serial output (115200 baud):**
```
✅ WiFi connected. IP: 192.168.1.105
✅ MQTT connected
📡 Subscribed to: traffic/signal/SIG-001
📨 MQTT [traffic/signal/SIG-001]: {"action":"GREEN","duration":15,"eta":10}
🟡 Safe transition: RED → YELLOW → GREEN
✅ GREEN active for 15s
⏱️  Override duration expired — reverting to normal cycle
🔄 Reverting to normal cycle. Reason: duration_expired
```

---

## Fail-Safe Verification Checklist

- [ ] Power cycle ESP32 — does it start RED? ✅
- [ ] Disconnect WiFi — does normal cycle continue? ✅
- [ ] Reconnect WiFi + MQTT — does it resume normally? ✅
- [ ] Send GREEN override — does it transition safely R→Y→G? ✅
- [ ] Wait 60 seconds — does it auto-revert? ✅
- [ ] Send STOP mid-override — does it revert immediately? ✅
- [ ] Kill MQTT broker — does it revert within 15s? ✅
- [ ] Trigger WDT by hanging loop — does it reboot to RED? ✅
