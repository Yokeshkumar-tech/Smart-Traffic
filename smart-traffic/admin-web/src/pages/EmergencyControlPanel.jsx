import { useState, useEffect, useCallback, useRef } from 'react'
import { MapContainer, TileLayer, Marker, Polyline, useMap, Circle } from 'react-leaflet'
import L from 'leaflet'
import { useSocket } from '../context/SocketContext'
import api from '../api/axios'
import styles from './EmergencyControlPanel.module.css'
import { 
  ShieldAlert, User, Navigation, MapPin, 
  Activity, Clock, Power, Loader2, Search,
  AlertCircle
} from 'lucide-react'
import LocationSearch from '../components/LocationSearch'

// Coordinates for Tamil Nadu (Chennai center as default fallback)
const TN_CENTER = [13.0827, 80.2707]

// Custom markers (reusing logic from LiveMapPage but customized for control panel)
const makeVehicleIcon = (color) => L.divIcon({
  className: '',
  html: `<div style="width:36px;height:36px;border-radius:50%;background:${color}22;border:2px solid ${color};display:flex;align-items:center;justify-content:center;box-shadow:0 0 12px ${color}66;animation:pulse 2s infinite;">
    <div style="width:12px;height:12px;border-radius:50%;background:${color};"></div>
  </div>
  <style>@keyframes pulse{0%{transform:scale(1)}50%{transform:scale(1.2)}100%{transform:scale(1)}}</style>`,
  iconSize: [36, 36],
  iconAnchor: [18, 18],
})

const makeDestIcon = () => L.divIcon({
  className: '',
  html: `<div style="width:24px;height:24px;border-radius:50%;background:var(--red-bright);border:3px solid #fff;box-shadow:0 0 15px var(--red-bright);"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
})

function FlyTo({ position }) {
  const map = useMap()
  useEffect(() => {
    if (position) map.flyTo(position, 15, { animate: true, duration: 1.5 })
  }, [position, map])
  return null
}

export default function EmergencyControlPanel() {
  const { activeSessions, stopSession, socket } = useSocket()
  
  const [drivers, setDrivers] = useState([])
  const [selectedDriverId, setSelectedDriverId] = useState('')
  const [loading, setLoading] = useState(false)
  const [starting, setStarting] = useState(false)
  const [pickup, setPickup] = useState({ lat: 13.082, lng: 80.270, name: 'Patient Location' })
  const [destination, setDestination] = useState({ lat: 13.085, lng: 80.275, name: 'Apollo Hospital' })
  const [signals, setSignals] = useState([])
  
  // Find if selected driver has an active session
  const activeSession = Object.values(activeSessions).find(s => 
    s.driverId_str === drivers.find(d => d._id === selectedDriverId)?.driverId ||
    s.driver?._id === selectedDriverId
  )

  useEffect(() => {
    fetchDrivers()
    fetchSignals()
  }, [])

  const fetchDrivers = async () => {
    setLoading(true)
    try {
      const res = await api.get('/api/admin/drivers?status=active&limit=100')
      setDrivers(res.data.data.drivers)
    } catch (e) {
      console.error('Failed to fetch drivers', e)
    } finally {
      setLoading(false)
    }
  }

  const fetchSignals = async () => {
    try {
      const res = await api.get('/api/admin/signals')
      setSignals(res.data.data.signals || [])
    } catch (e) {}
  }

  const selectedDriver = drivers.find(d => d._id === selectedDriverId)

  const handleStartEmergency = async () => {
    if (!selectedDriver) return
    if (Object.keys(activeSessions).length > 0) {
      alert('Only one active emergency session allowed at a time for safety.')
      return
    }

    if (!confirm(`ACTIVATE EMERGENCY PROTOCOL for ${selectedDriver.name}?\n\nThis will override traffic signals along the route.`)) {
      return
    }

    setStarting(true)
    try {
      await api.post('/api/admin/sessions/start', {
        driverId: selectedDriver._id,
        patientLat: pickup.lat,
        patientLng: pickup.lng,
        patientName: pickup.name,
        hospitalLat: destination.lat,
        hospitalLng: destination.lng,
        hospitalName: destination.name,
        destinationLat: destination.lat,
        destinationLng: destination.lng,
        destinationName: destination.name
      })
    } catch (e) {
      alert(e.response?.data?.message || 'Failed to start emergency session')
    } finally {
      setStarting(false)
    }
  }

  const handleStopEmergency = () => {
    if (activeSession) {
      if (confirm('FORCE STOP this emergency session? All signals will return to normal cycle.')) {
        stopSession(activeSession.sessionId || activeSession._id)
      }
    }
  }

  const vehiclePos = activeSession?.lat ? [activeSession.lat, activeSession.lng] : null
  const pickupPos = activeSession ? (activeSession.patientLat ? [activeSession.patientLat, activeSession.patientLng] : null) : [pickup.lat, pickup.lng]
  const destPos = activeSession ? [activeSession.hospitalLat || activeSession.destinationLat, activeSession.hospitalLng || activeSession.destinationLng] : [destination.lat, destination.lng]
  const route = activeSession?.routePolyline?.map(p => [p.lat, p.lng])
  const currentPhase = activeSession?.currentPhase || 1;

  return (
    <div className={styles.page}>
      {/* ── Sidebar ── */}
      <div className={styles.sidebar}>
        <div className={styles.sideHeader}>
          <div className={styles.title}>
            <ShieldAlert size={24} />
            Emergency Control
          </div>
          <div className={styles.subtitle}>System Management Panel</div>
        </div>

        <div className={styles.controls}>
          {/* Driver Selection */}
          <div className={styles.section}>
            <label className={styles.label}>Select Available Driver</label>
            <div style={{ position: 'relative' }}>
              <select 
                className={styles.select}
                value={selectedDriverId}
                onChange={e => setSelectedDriverId(e.target.value)}
                disabled={activeSession}
              >
                <option value="">-- Select Active Driver --</option>
                {drivers.map(d => (
                  <option key={d._id} value={d._id}>{d.name} ({d.driverId})</option>
                ))}
              </select>
            </div>
          </div>

          {/* Pickup Selection */}
          <div className={styles.section}>
            <LocationSearch 
              label="Pickup Location (Phase 1)"
              placeholder="Search pickup point..."
              value={pickup}
              onSelect={(loc) => setPickup(loc)}
              disabled={activeSession}
            />
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
              * You can drag the map marker to refine the location.
            </div>
          </div>

          {/* Destination Selection */}
          <div className={styles.section}>
            <LocationSearch 
              label="Destination Target (Phase 2)"
              placeholder="Search destination..."
              value={destination}
              onSelect={(loc) => setDestination(loc)}
              disabled={activeSession}
            />
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
              * You can drag the map marker to refine the location.
            </div>
          </div>

          {/* Selected Driver Profile */}
          {selectedDriver && (
            <div className={styles.driverCard}>
              <div className={styles.driverHeader}>
                <div className={styles.avatar}>{selectedDriver.name[0]}</div>
                <div className={styles.driverInfo}>
                  <div className={styles.driverName}>{selectedDriver.name}</div>
                  <div className={styles.driverId}>{selectedDriver.driverId}</div>
                </div>
                <div className={styles.vehicleChip}>{selectedDriver.authorizedVehicleType}</div>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', gap: 12 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Activity size={12} color={activeSession ? 'var(--red-bright)' : 'var(--green-bright)'} />
                  {activeSession ? 'IN MISSION' : 'AVAILABLE'}
                </span>
                <span>• {selectedDriver.phone || 'No Phone'}</span>
              </div>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className={styles.actionGrid}>
          {activeSession ? (
            <button className={styles.btnStop} onClick={handleStopEmergency}>
              <Power size={20} />
              STOP EMERGENCY
            </button>
          ) : (
            <button 
              className={styles.btnStart} 
              onClick={handleStartEmergency}
              disabled={!selectedDriverId || starting}
            >
              {starting ? <Loader2 size={20} className="animate-spin" /> : <ShieldAlert size={20} />}
              START EMERGENCY
            </button>
          )}
        </div>
      </div>

      {/* ── Map Area ── */}
      <div className={styles.mapArea}>
        <MapContainer
          center={vehiclePos || destPos || TN_CENTER}
          zoom={13}
          style={{ height: '100%', width: '100%' }}
        >
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          />

          {vehiclePos && <FlyTo position={vehiclePos} />}

          {/* Route */}
          {route && (
            <Polyline 
              positions={route} 
              pathOptions={{ 
                color: currentPhase === 1 ? '#3b82f6' : 'var(--green-bright)', // Phase 1: Blue, Phase 2: Green
                weight: 6, 
                opacity: 0.8 
              }} 
            />
          )}

          {/* Vehicle Marker */}
          {vehiclePos && (
            <Marker position={vehiclePos} icon={makeVehicleIcon('#ff3a5c')}>
              <Circle 
                center={vehiclePos} 
                radius={500} 
                pathOptions={{ color: 'var(--red-bright)', fillOpacity: 0.1, weight: 1, dashArray: '5, 10' }} 
              />
            </Marker>
          )}

          {/* Pickup Marker */}
          {pickupPos && (
            <Marker 
              position={pickupPos} 
              icon={makeDestIcon()} 
              draggable={!activeSession}
              eventHandlers={{
                dragend: (e) => {
                  const marker = e.target;
                  const pos = marker.getLatLng();
                  setPickup(prev => ({ ...prev, lat: pos.lat, lng: pos.lng }));
                }
              }}
            />
          )}

          {/* Destination Marker */}
          <Marker 
            position={destPos} 
            icon={makeDestIcon()} 
            draggable={!activeSession}
            eventHandlers={{
              dragend: (e) => {
                const marker = e.target;
                const pos = marker.getLatLng();
                setDestination(prev => ({ ...prev, lat: pos.lat, lng: pos.lng }));
              }
            }}
          />

          {/* Traffic Signals */}
          {signals.map(sig => {
            const isAffected = activeSession && route && distanceToPolyline(sig.latitude, sig.longitude, activeSession.routePolyline) < 50
            return (
              <Marker
                key={sig._id}
                position={[sig.latitude, sig.longitude]}
                icon={L.divIcon({
                  className: '',
                  html: `<div style="width:12px;height:12px;border-radius:50%;background:${isAffected ? 'var(--green-bright)' : '#1b263b'};border:2px solid #fff;box-shadow:0 0 10px ${isAffected ? 'var(--green-bright)' : 'transparent'};"></div>`,
                  iconSize: [12, 12],
                  iconAnchor: [6, 6]
                })}
              />
            )
          })}
        </MapContainer>

        {/* Live Status Overlay */}
        <div className={styles.statusOverlay}>
          <div className={`${styles.statusBadge} ${activeSession ? styles.statusActive : styles.statusInactive}`}>
            <Activity size={14} />
            {activeSession ? 'EMERGENCY ACTIVE' : 'SYSTEM STANDBY'}
          </div>

          <div className={styles.statRow}>
            <span className={styles.statLabel}>Active Driver</span>
            <span className={styles.statValue}>{activeSession?.driverName || '—'}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Current Speed</span>
            <span className={styles.statValue}>{activeSession?.speed || 0} km/h</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Distance to Dest</span>
            <span className={styles.statValue}>
              {activeSession?.distanceMeters 
                ? (activeSession.distanceMeters > 1000 ? (activeSession.distanceMeters/1000).toFixed(1)+'km' : activeSession.distanceMeters+'m')
                : '—'}
            </span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>ETA</span>
            <span className={styles.statValue}>
              {activeSession?.etaSeconds ? Math.ceil(activeSession.etaSeconds/60)+' min' : '—'}
            </span>
          </div>
          <div className={styles.statRow} style={{ border: 'none' }}>
            <span className={styles.statLabel}>Last Ping</span>
            <span className={styles.statValue} style={{ fontSize: 11 }}>
              {activeSession ? new Date().toLocaleTimeString() : '—'}
            </span>
          </div>

          {activeSession && (
            <div style={{ marginTop: 16, padding: 12, background: 'rgba(230, 57, 70, 0.1)', borderRadius: 8, border: '1px solid var(--red-dim)' }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: currentPhase === 1 ? '#3b82f6' : 'var(--red-bright)', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <AlertCircle size={12} />
                PROTOCOL DELTA-9 ACTIVE - {currentPhase === 1 ? 'PHASE 1 (TO PICKUP)' : 'PHASE 2 (TO HOSPITAL)'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Signals within 500m projected route are being pre-cleared.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// Helper to calculate distance to polyline for visualization
function distanceToPolyline(lat, lng, polyline) {
  if (!polyline || polyline.length < 2) return 999999
  // Simple approximation for visualization
  let minDist = 999999
  for (let p of polyline) {
    const d = Math.sqrt(Math.pow(lat - p.lat, 2) + Math.pow(lng - p.lng, 2))
    if (d < minDist) minDist = d
  }
  return minDist * 111320 // deg to m roughly
}
