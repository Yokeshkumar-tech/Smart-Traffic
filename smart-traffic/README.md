# 🚦 Smart Traffic Automation System

End-to-end emergency vehicle signal override system.

```
smart-traffic/
├── backend/          ← Node.js + Express + MongoDB + Socket.IO + MQTT (Phases 1 & 3)
├── face-service/     ← Python Flask + DeepFace face recognition (Phase 2)
├── driver-app/       ← React Native + Expo mobile app for drivers (Phase 2)
├── admin-web/        ← React + Vite admin dashboard (Phase 4)
├── esp32/            ← Arduino firmware for traffic signal hardware (Phase 3)
└── docker-compose.yml← One-command startup for backend services
```

---

## Architecture

```
Driver App (Mobile)
    │ HTTPS + JWT
    ▼
Backend API (Node.js :5000)
    ├── MongoDB ── stores drivers, sessions, alerts
    ├── Socket.IO ── real-time push to admin dashboard
    ├── MQTT ── publishes GREEN/STOP to ESP32 devices
    └── Face Service :5001 (Python)
            └── DeepFace VGG-Face verification

Admin Dashboard (React :5173)
    └── WebSocket ← live GPS, alerts, session events

ESP32 Devices (Hardware)
    └── MQTT subscriber → controls physical traffic lights
```

---

## Quick Start (Docker — recommended)

### Prerequisites
- Docker + Docker Compose
- Git

### 1. Clone & configure
```bash
git clone <repo-url>
cd smart-traffic

# Create backend environment file
cp backend/.env.example backend/.env
# Edit backend/.env — set JWT secrets, SMTP, MQTT broker
```

### 2. Start all backend services
```bash
docker-compose up -d
```

This starts MongoDB, the Node.js backend, and the Python face service together.

### 3. Verify everything is running
```bash
curl http://localhost:5000/health
# → {"success":true,"message":"Smart Traffic API is running"}

curl http://localhost:5001/health
# → {"status":"healthy","model":"VGG-Face"}
```

### 4. Create the first admin account
```bash
# MongoDB shell
docker exec -it smart-traffic-mongo mongosh smart_traffic

db.admins.insertOne({
  name: "Admin",
  email: "admin@example.com",
  password: "$2a$12$LTJc9N2JXa34s9mRj/RRZeYivHe0XG4tGO5IXaZDzWFGdypmfj0Qq", // "Admin@1234"
  role: "admin",
  isActive: true,
  createdAt: new Date()
})
exit
```

---

## Running Without Docker

### Backend (Node.js)
```bash
cd backend
cp .env.example .env       # Fill in your values
npm install
npm run dev                # Starts on :5000
```

### Face Service (Python)
```bash
cd face-service
python -m venv venv
source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
# First run downloads VGG-Face model (~500MB, one-time)
python app.py              # Starts on :5001
```

### Admin Dashboard (React)
```bash
cd admin-web
cp .env.example .env       # Set VITE_API_URL=http://localhost:5000
npm install
npm run dev                # Opens at http://localhost:5173
```

### Driver App (React Native)
```bash
cd driver-app
npm install

# IMPORTANT: Edit app.json → extra.API_BASE_URL
# Set to your machine's LAN IP (not localhost!) e.g. http://192.168.1.100:5000
# Find your IP: ifconfig | grep "inet " (Mac/Linux) or ipconfig (Windows)

npx expo start
# Scan QR code with Expo Go app on your phone
```

---

## Environment Variables

### `backend/.env`
| Variable | Description | Example |
|---|---|---|
| `MONGO_URI` | MongoDB connection string | `mongodb://localhost:27017/smart_traffic` |
| `JWT_SECRET` | JWT signing secret (min 32 chars) | random string |
| `JWT_REFRESH_SECRET` | Refresh token secret | random string |
| `SMTP_USER` | Gmail address for sending emails | `you@gmail.com` |
| `SMTP_PASS` | Gmail App Password | 16-char app password |
| `MQTT_BROKER_URL` | MQTT broker URL | `mqtt://broker.hivemq.com` |
| `FACE_SERVICE_URL` | Python face service URL | `http://localhost:5001` |
| `FACE_API_KEY` | Shared secret for face service auth | random string |
| `CLIENT_URL` | Admin dashboard URL (for CORS) | `http://localhost:5173` |

### `admin-web/.env`
| Variable | Description |
|---|---|
| `VITE_API_URL` | Backend URL, e.g. `http://localhost:5000` |

### `driver-app/app.json` → `extra.API_BASE_URL`
Must be your machine's **LAN IP** (e.g. `http://192.168.1.100:5000`), not `localhost`.

---

## API Reference

### Admin Endpoints
| Method | Route | Description |
|---|---|---|
| POST | `/api/admin/login` | Admin login → JWT |
| POST | `/api/admin/drivers` | Create driver + upload face photo |
| GET | `/api/admin/drivers` | List all drivers |
| PATCH | `/api/admin/drivers/:id/status` | Activate / deactivate |
| DELETE | `/api/admin/drivers/:id` | Delete driver |
| GET | `/api/admin/sessions` | All sessions (paginated) |
| GET | `/api/admin/sessions/active` | Currently active sessions |
| POST | `/api/admin/sessions/:id/stop` | Force-stop a session |
| GET | `/api/admin/alerts` | Alert history |
| POST | `/api/admin/alerts/mark-all-read` | Mark all read |
| POST | `/api/admin/signals` | Register ESP32 signal device |
| GET | `/api/admin/signals` | List all signals |

### Driver Endpoints
| Method | Route | Description |
|---|---|---|
| POST | `/api/driver/login` | Step 1 — credentials → temp token |
| POST | `/api/driver/face-verify` | Step 2 — selfie → full JWT |
| POST | `/api/driver/session/start` | Begin emergency session |
| POST | `/api/driver/session/gps` | Stream GPS (called every 3s) |
| POST | `/api/driver/session/stop` | End session |
| GET | `/api/driver/session/active` | Check active session |

---

## WebSocket Events (Socket.IO)

| Event | Direction | Payload |
|---|---|---|
| `session:started` | Server → Admin | `{ sessionId, driverName, vehicleType, destinationName }` |
| `gps:update` | Server → Admin | `{ sessionId, lat, lng, speed, etaSeconds, distanceMeters, signalsTriggered }` |
| `session:stopped` | Server → Admin | `{ sessionId, status, stoppedBy }` |
| `alert:delay` | Server → Admin | `{ sessionId, driverName, overdueMinutes, distanceMeters }` |
| `alert:gpslost` | Server → Admin | `{ sessionId, driverName }` |
| `admin:stop` | Admin → Server | `{ sessionId }` — force-stop from dashboard |

---

## MQTT Topics (ESP32 ↔ Backend)

| Topic | Direction | Payload |
|---|---|---|
| `traffic/signal/SIG-001` | Backend → ESP32 | `{ action: "GREEN", duration: 35, eta: 27 }` |
| `traffic/emergency/stop` | Backend → ESP32 | `{ action: "STOP" }` — broadcast to all |
| `traffic/heartbeat` | Backend → ESP32 | `{ alive: true }` — every 5s during session |
| `traffic/signal/SIG-001/status` | ESP32 → Backend | `{ state: "GREEN", mode: "override" }` |

---

## ESP32 Hardware Setup

See [`esp32/HARDWARE_SETUP.md`](esp32/HARDWARE_SETUP.md) for:
- Bill of materials
- Wiring diagram
- Arduino IDE setup
- Flash instructions
- Signal registration in backend

---

## Authentication Flow (Driver App)

```
1. Driver enters DRV-XXXX + password
   → POST /api/driver/login
   ← tempToken (valid 10 min, role=driver_preauth)

2. Camera opens, auto-captures selfie after 3s countdown
   → POST /api/driver/face-verify (multipart: selfie + tempToken)
   → Backend calls Python face service
   → DeepFace compares selfie vs reference photo (VGG-Face, cosine distance)
   ← Full JWT on match (confidence shown to driver)
   ← 401 on mismatch (up to 3 retries)
```

---

## GPS & Signal Override Flow

```
Every 3 seconds during active session:
  Driver App → POST /api/driver/session/gps { lat, lng, speed }
  
  GPS Engine:
    1. Haversine distance to destination
    2. ETA = distance×1.3 / speed (fallback: vehicle-type average)
    3. Find signals within 200m AND ahead of vehicle
    4. MQTT publish GREEN to each qualifying signal
    5. Check delay: if currentTime > ETA AND distance > 100m → alert
    6. Check GPS lost: if no update for 10s → alert; 30s → auto-stop
    7. WebSocket emit → admin dashboard live map
  
  ESP32 receives GREEN:
    1. RED → YELLOW (1.5s) → GREEN
    2. Holds GREEN for `duration` seconds
    3. Auto-reverts GREEN → YELLOW → RED
    4. Reverts immediately on STOP command or heartbeat timeout (15s)
```

---

## Project Status

| Phase | Status | Description |
|---|---|---|
| Phase 1 | ✅ Complete | Backend: MongoDB, JWT auth, email, MQTT, Socket.IO |
| Phase 2 | ✅ Complete | Face recognition service + driver mobile app |
| Phase 3 | ✅ Complete | GPS engine, ETA, delay detection, MQTT signal override |
| Phase 4 | ✅ Complete | Admin web dashboard with live map + WebSocket |
| Phase 5 | 🔲 Pending | Integration testing + cloud deployment |
