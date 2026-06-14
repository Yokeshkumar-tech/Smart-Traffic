/**
 * LiveMapPage.jsx — OpenStreetMap version (no API key needed)
 *
 * Map stack:
 *   - react-leaflet + OpenStreetMap tiles   (map rendering — free, no key)
 *   - ORS Directions API via BACKEND        (route polyline — fetched server-side,
 *                                            cached per session, sent via WebSocket)
 *   - Leaflet DivIcon                       (custom markers)
 *
 * Route polyline flow:
 *   Driver starts session → backend fetches ORS route → stores on EmergencySession
 *   → emits via session:started / gps:update / corridor:cleared WebSocket events
 *   → SocketContext stores routePolyline on each session
 *   → LiveMapPage reads session.routePolyline — NO client-side ORS call needed
 *
 * Traffic Signal cycle (matches real ESP32 hardware):
 *   Normal : RED 30s → GREEN 25s → YELLOW 5s → repeat
 *   Override: Immediately GREEN for override duration, then resume normal cycle
 *   CrossRed: Hold RED for duration, then resume normal cycle
 */

import { useState, useEffect, useRef, useCallback, Fragment, useMemo } from 'react'
import { MapContainer, TileLayer, Marker, Popup, Circle, Polyline, useMap } from 'react-leaflet'
import L from 'leaflet'
import { useSocket } from '../context/SocketContext'
import api from '../api/axios'
import styles from './LiveMapPage.module.css'
import { Navigation, Radio, Square } from 'lucide-react'

// ─── Hardware-matched cycle timings (seconds) ─────────────────────────────────
const CYCLE = { red: 30, green: 25, yellow: 5 }
const CYCLE_TOTAL = CYCLE.red + CYCLE.green + CYCLE.yellow

/**
 * Compute the current signal phase from a given cycle start timestamp.
 * Returns { phase: 'red'|'green'|'yellow', remaining: seconds }
 */
function getCyclePhase(cycleStartMs) {
  const elapsed = ((Date.now() - cycleStartMs) / 1000) % CYCLE_TOTAL
  if (elapsed < CYCLE.red) {
    return { phase: 'red',    remaining: Math.ceil(CYCLE.red - elapsed) }
  } else if (elapsed < CYCLE.red + CYCLE.green) {
    return { phase: 'green',  remaining: Math.ceil(CYCLE.red + CYCLE.green - elapsed) }
  } else {
    return { phase: 'yellow', remaining: Math.ceil(CYCLE_TOTAL - elapsed) }
  }
}

/**
 * useSignalCycle — per-signal live phase tracker.
 * Each signal gets a stable random cycleStart offset so they don't all
 * blink together (realistic). Override and cross-red states take priority.
 */
function useSignalCycle(sig, overrideInfo, crossRedInfo) {
  // Stable phase offset per signal ID (deterministic from signalId hash)
  const cycleStartRef = useRef(null)
  if (!cycleStartRef.current) {
    // Hash the signalId to a deterministic offset (0..CYCLE_TOTAL*1000)
    let h = 0
    for (let i = 0; i < sig.signalId.length; i++) h = (h * 31 + sig.signalId.charCodeAt(i)) >>> 0
    const offsetMs = (h % (CYCLE_TOTAL * 1000))
    cycleStartRef.current = Date.now() - offsetMs
  }

  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 500)
    return () => clearInterval(id)
  }, [])

  // Override takes priority
  if (overrideInfo) {
    const secLeft = Math.max(0, Math.ceil((overrideInfo.until || 0) - Date.now()) / 1000)
    return { phase: 'override', remaining: Math.ceil(secLeft), label: 'EMERGENCY GREEN' }
  }

  // Cross-red forced hold
  if (crossRedInfo) {
    const secLeft = Math.max(0, Math.ceil((crossRedInfo.until || 0) - Date.now()) / 1000)
    return { phase: 'cross_red', remaining: Math.ceil(secLeft), label: 'CROSS HELD RED' }
  }

  // Normal cycle
  const { phase, remaining } = getCyclePhase(cycleStartRef.current)
  return { phase, remaining, label: phase.toUpperCase() }
}

const VEHICLE_COLORS = { ambulance: '#ff3a5c', fire: '#ff6b35', police: '#4a9fff' }
const DEFAULT_CENTER = [11.1271, 78.6569] // Tamil Nadu Center

// ─── Custom Leaflet icons ─────────────────────────────────────────────────────
const makeVehicleIcon = (color) => L.divIcon({
  className: '',
  html: `
    <div style="
      width:36px;height:36px;border-radius:50%;
      background:${color}22;border:2px solid ${color};
      display:flex;align-items:center;justify-content:center;
      box-shadow:0 0 12px ${color}66;position:relative;
    ">
      <div style="width:12px;height:12px;border-radius:50%;background:${color};"></div>
      <div style="
        position:absolute;width:48px;height:48px;border-radius:50%;
        border:1px solid ${color}44;top:-6px;left:-6px;
        animation:pulse-ring 2s infinite;
      "></div>
    </div>
    <style>@keyframes pulse-ring{0%{transform:scale(1);opacity:1}100%{transform:scale(1.5);opacity:0}}</style>
  `,
  iconSize: [36, 36],
  iconAnchor: [18, 18],
})

/**
 * Build a realistic traffic-light DivIcon for a given phase.
 * phase: 'red' | 'green' | 'yellow' | 'override' | 'cross_red'
 */
const PHASE_COLORS = {
  red:      { r: '#ff3a3a', g: '#1a2a1a', y: '#1a1a0a', glow: '#ff3a3a66', border: '#ff3a3a' },
  green:    { r: '#1a0a0a', g: '#00d2be', y: '#1a1a0a', glow: '#00d2be66', border: '#00d2be' },
  yellow:   { r: '#1a0a0a', g: '#1a2a1a', y: '#ffcc00', glow: '#ffcc0066', border: '#ffcc00' },
  override: { r: '#0a1a0a', g: '#00ff88', y: '#0a1a0a', glow: '#00ff8899', border: '#00ff88' },
  cross_red:{ r: '#ff1a1a', g: '#0a1a0a', y: '#0a0a0a', glow: '#ff1a1a88', border: '#ff3a3a' },
}

const makeSignalIcon = (phase) => {
  const c = PHASE_COLORS[phase] || PHASE_COLORS.red
  const pulseStyle = `animation:sig-pulse 1s infinite`
  const isOverride = phase === 'override'
  const isCrossRed = phase === 'cross_red'

  return L.divIcon({
    className: '',
    html: `
      <style>
        @keyframes sig-pulse { 0%,100%{opacity:1} 50%{opacity:0.55} }
        @keyframes sig-ovride { 0%,100%{box-shadow:0 0 10px ${c.glow},0 0 20px ${c.glow}} 50%{box-shadow:0 0 18px ${c.glow},0 0 35px ${c.glow}} }
      </style>
      <div style="
        width:22px; padding:3px 4px; border-radius:5px;
        background:#0d1520; border:1.5px solid ${c.border};
        display:flex; flex-direction:column; gap:2px; align-items:center;
        box-shadow:0 0 8px ${c.glow};
        ${isOverride || isCrossRed ? 'animation:sig-ovride 1s infinite' : ''};
      ">
        <div style="width:10px;height:10px;border-radius:50%;background:${c.r};box-shadow:${phase==='red'||phase==='cross_red' ? '0 0 6px '+c.r : 'none'}"></div>
        <div style="width:10px;height:10px;border-radius:50%;background:${c.y};box-shadow:${phase==='yellow' ? '0 0 6px '+c.y : 'none'}"></div>
        <div style="width:10px;height:10px;border-radius:50%;background:${c.g};box-shadow:${phase==='green'||phase==='override' ? '0 0 6px '+c.g : 'none'}"></div>
      </div>
    `,
    iconSize: [22, 42],
    iconAnchor: [11, 21],
  })
}

const makeDestinationIcon = (type) => L.divIcon({
  className: '',
  html: `<div style="
    width:24px;height:24px;border-radius:12px;
    background:${type === 'patient' ? '#FFCC00' : '#4a9fff'};
    border:2px solid #fff;
    display:flex;align-items:center;justify-content:center;
    box-shadow:0 0 8px rgba(0,0,0,0.5);
  ">
    <span style="font-size:12px;">${type === 'patient' ? '🧍' : '🏥'}</span>
  </div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
})

// Fly map to coordinates
function FlyTo({ lat, lng }) {
  const map = useMap()
  useEffect(() => {
    if (lat && lng) map.flyTo([lat, lng], 16, { animate: true, duration: 1.2 })
  }, [lat, lng])
  return null
}

// ─── Animated Signal Marker ────────────────────────────────────────────────────
function SignalMarker({ sig, overrideInfo, crossRedInfo }) {
  const { phase, remaining, label } = useSignalCycle(sig, overrideInfo, crossRedInfo)

  // Re-render icon every tick by keying the Marker on phase+remaining
  const icon = useMemo(() => makeSignalIcon(phase), [phase])

  const phaseColors = {
    red: '#ff3a3a', green: '#00d2be', yellow: '#ffcc00',
    override: '#00ff88', cross_red: '#ff1a1a',
  }
  const phaseColor = phaseColors[phase] || '#888'

  return (
    <Marker position={[sig.latitude, sig.longitude]} icon={icon} key={`${sig.signalId}-${phase}`}>
      <Popup>
        <div className={styles.popupContent}>
          <strong>{sig.name || sig.signalId}</strong>
          <div className="mono" style={{ fontSize: 11, color: '#555' }}>{sig.mqttTopic}</div>
          <div style={{
            marginTop: 6, display: 'flex', alignItems: 'center', gap: 6,
            color: phaseColor, fontWeight: 700, fontSize: 12
          }}>
            <span style={{
              width: 9, height: 9, borderRadius: '50%', background: phaseColor,
              display: 'inline-block', boxShadow: `0 0 6px ${phaseColor}`
            }}/>
            {label}
            {remaining > 0 && <span style={{ fontFamily: 'monospace', marginLeft: 4 }}>{remaining}s</span>}
          </div>
          {phase === 'override' && (
            <div style={{ fontSize: 10, color: '#888', marginTop: 3 }}>🚨 Emergency vehicle approaching</div>
          )}
          {phase === 'cross_red' && (
            <div style={{ fontSize: 10, color: '#888', marginTop: 3 }}>🚫 Cross-traffic held — clearing path</div>
          )}
          {(phase === 'red' || phase === 'green' || phase === 'yellow') && (
            <div style={{ fontSize: 10, color: '#888', marginTop: 3 }}>⏱ Normal hardware cycle</div>
          )}
        </div>
      </Popup>
    </Marker>
  )
}

export default function LiveMapPage() {
  const { activeSessions, idleDrivers = {}, signalOverrides, crossRedSignals = {}, stopSession } = useSocket()
  const [signals, setSignals] = useState([])
  const [selected, setSelected] = useState(null)
  const [focusCoords, setFocusCoords] = useState(null)
  // Route polylines come from WebSocket (server-side ORS fetch) — no client fetch needed

  useEffect(() => { fetchSignals() }, [])

  const fetchSignals = async () => {
    try {
      const res = await api.get('/api/admin/signals')
      setSignals(res.data.data.signals || [])
    } catch (e) { }
  }

  const sessions = Object.values(activeSessions)

  const handleFocus = useCallback((s) => {
    setSelected(s.sessionId)
    if (s.lat && s.lng) setFocusCoords({ lat: s.lat, lng: s.lng })
  }, [])

  const handleStop = async (sessionId) => {
    if (confirm('Force-stop this emergency session?')) stopSession(sessionId)
  }

  return (
    <div className={styles.page}>
      {/* ── Sidebar ─────────────────────────────────────────────────────── */}
      <div className={styles.sidebar}>
        <div className={styles.sideHeader}>
          <div className={styles.sideTitle}>
            <div className={`live-dot ${sessions.length > 0 ? 'red' : ''}`} />
            Active Sessions
            {sessions.length > 0 && <span className={styles.count}>{sessions.length}</span>}
          </div>
          <button className={styles.refreshBtn} onClick={fetchSignals}>↻</button>
        </div>

        {sessions.length === 0 ? (
          <div className={styles.empty}>
            <Navigation size={28} opacity={0.2} />
            <p>No active sessions</p>
          </div>
        ) : (
          <div className={styles.sessionCards}>
            {sessions.map(s => (
              <div
                key={s.sessionId}
                className={`${styles.sessionCard} ${selected === s.sessionId ? styles.sessionCardActive : ''}`}
                onClick={() => handleFocus(s)}
              >
                <div className={styles.scHeader}>
                  <VehicleChip type={s.vehicleType} />
                  <StatusDot status={s.status} />
                </div>
                <div className={styles.scName}>{s.driverName}</div>
                <div className={styles.scId}>{s.driverId_str}</div>
                <div className={styles.scStats}>
                  {s.etaSeconds != null && <Stat label="ETA" value={`${Math.max(0, Math.ceil(s.etaSeconds / 60))}m`} />}
                  {s.distanceMeters != null && <Stat label="DIST" value={s.distanceMeters >= 1000 ? (s.distanceMeters / 1000).toFixed(1) + 'km' : Math.round(s.distanceMeters) + 'm'} />}
                  <Stat label="SPD" value={`${s.speed || 0}km/h`} />
                </div>
                <div className={styles.scDest}>→ {s.destinationName || 'Destination'}</div>
                <button className={styles.stopBtn} onClick={e => { e.stopPropagation(); handleStop(s.sessionId) }}>
                  <Square size={10} fill="currentColor" /> FORCE STOP
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Signal list */}
        <div className={styles.signalSection}>
          <div className={styles.signalHeader}><Radio size={13} /> Registered Signals ({signals.length})</div>
          <div className={styles.signalList}>
            {signals.map(sig => {
              const overridden   = !!signalOverrides[sig.signalId]
              const crossBlocked = !!crossRedSignals[sig.signalId]
              return (
                <div
                  key={sig.signalId}
                  className={`${styles.signalRow}
                    ${overridden ? styles.signalOverridden : ''}
                    ${crossBlocked ? styles.signalCrossBlocked : ''}`}
                >
                  <SignalPhaseDot overridden={overridden} crossBlocked={crossBlocked} signalId={sig.signalId} />
                  <span className="mono" style={{fontSize:10}}>{sig.signalId}</span>
                  <span className={styles.signalName}>{sig.name}</span>
                  {overridden   && <span className={styles.overridePill}>GREEN</span>}
                  {crossBlocked && <span className={styles.crossBlockPill}>RED</span>}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* ── OSM Map ──────────────────────────────────────────────────────── */}
      <div className={styles.mapWrap}>
        <MapContainer
          center={DEFAULT_CENTER}
          zoom={7}
          style={{ height: '100%', width: '100%' }}
          zoomControl={true}
        >
          {/* OpenStreetMap tiles — completely free, no key */}
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          />

          {focusCoords && <FlyTo lat={focusCoords.lat} lng={focusCoords.lng} />}

          {/* Alternative Route polylines */}
          {sessions.map(s => {
            const alts = s.altPolylines || []
            return alts.map((alt, idx) => {
              const positions = alt?.length > 1 ? alt.map(p => [p.lat, p.lng]) : null
              return positions ? (
                <Polyline
                  key={`alt-route-${s.sessionId}-${idx}`}
                  positions={positions}
                  pathOptions={{ color: '#7a8fa8', weight: 4, opacity: 0.6, dashArray: '8, 8' }}
                />
              ) : null
            })
          })}

          {/* Primary Route polylines — real road path from ORS */}
          {sessions.map(s => {
            const color = VEHICLE_COLORS[s.vehicleType] || '#00d2be'
            const poly = s.routePolyline
            // routePolyline comes from socket as [{lat,lng},...] — convert to [[lat,lng]] for Leaflet
            const positions = poly?.length > 1
              ? poly.map(p => [p.lat, p.lng])
              : null
            return positions ? (
              <Polyline
                key={`route-${s.sessionId}`}
                positions={positions}
                pathOptions={{ color, weight: 5, opacity: 0.9 }}
              />
            ) : null
          })}

          {/* Vehicle markers */}
          {sessions.map(s => s.lat && s.lng && (
            <Marker
              key={s.sessionId}
              position={[s.lat, s.lng]}
              icon={makeVehicleIcon(VEHICLE_COLORS[s.vehicleType] || '#00d2be')}
              eventHandlers={{ click: () => handleFocus(s) }}
            >
              <Popup className={styles.popup}>
                <div className={styles.popupContent}>
                  <strong>{s.driverName}</strong>
                  <div>{s.vehicleType?.toUpperCase()} · {s.driverId_str}</div>
                  {s.etaSeconds != null && <div>ETA: {Math.ceil(s.etaSeconds / 60)} min</div>}
                  <div>Speed: {s.speed || 0} km/h</div>
                  {s.destinationName && <div>→ {s.destinationName}</div>}
                </div>
              </Popup>
            </Marker>
          ))}

          {/* Idle Driver markers (Gray/Semi-transparent) */}
          {Object.values(idleDrivers).map(d => (
            <Marker
              key={`idle-${d.driverId}`}
              position={[d.lat, d.lng]}
              icon={makeVehicleIcon('#8a9bb0')}
            >
              <Popup className={styles.popup}>
                <div className={styles.popupContent}>
                  <strong>{d.driverName} (Idle)</strong>
                  <div>{d.vehicleType?.toUpperCase()} · {d.driverId_str}</div>
                  <div style={{ color: '#8a9bb0', fontSize: 11 }}>Status: Off-Duty / Waiting</div>
                </div>
              </Popup>
            </Marker>
          ))}

          {/* Destination markers */}
          {sessions.map(s => (
            <Fragment key={`dests-${s.sessionId}`}>
              {s.patientLat && s.patientLng && (
                <Marker
                  position={[s.patientLat, s.patientLng]}
                  icon={makeDestinationIcon('patient')}
                >
                  <Popup>
                    <div className={styles.popupContent}>
                      <strong>Pickup (Patient)</strong>
                      <div>{s.patientName}</div>
                    </div>
                  </Popup>
                </Marker>
              )}
              {(s.hospitalLat || s.destinationLat) && (
                <Marker
                  position={[s.hospitalLat || s.destinationLat, s.hospitalLng || s.destinationLng]}
                  icon={makeDestinationIcon('hospital')}
                >
                  <Popup>
                    <div className={styles.popupContent}>
                      <strong>Dropoff (Hospital)</strong>
                      <div>{s.hospitalName || s.destinationName}</div>
                    </div>
                  </Popup>
                </Marker>
              )}
            </Fragment>
          ))}

          {/* Signal markers — animated hardware cycle */}
          {signals.map(sig => (
            <SignalMarker
              key={sig.signalId}
              sig={sig}
              overrideInfo={signalOverrides[sig.signalId] || null}
              crossRedInfo={crossRedSignals[sig.signalId] || null}
            />
          ))}

          {/* 500m trigger radius */}
          {sessions.map(s => s.lat && s.lng && (
            <Circle
              key={`radius-${s.sessionId}`}
              center={[s.lat, s.lng]}
              radius={500}
              pathOptions={{
                color: VEHICLE_COLORS[s.vehicleType] || '#00d2be',
                fillColor: VEHICLE_COLORS[s.vehicleType] || '#00d2be',
                fillOpacity: 0.04,
                weight: 1,
                dashArray: '4 4',
              }}
            />
          ))}
        </MapContainer>

        {/* Legend */}
        <div className={styles.legend}>
          <div className={styles.legendTitle}>VEHICLES</div>
          <LegendItem color="#ff3a5c" label="Ambulance" />
          <LegendItem color="#ff6b35" label="Fire" />
          <LegendItem color="#4a9fff" label="Police" />
          <LegendItem color="#8a9bb0" label="Idle/Off-duty" />
          <div className={styles.legendDivider}/>
          <div className={styles.legendTitle}>SIGNALS</div>
          <SignalLegendItem phase="red"      label="Normal — RED" />
          <SignalLegendItem phase="green"    label="Normal — GREEN" />
          <SignalLegendItem phase="yellow"   label="Normal — YELLOW" />
          <SignalLegendItem phase="override" label="Emergency GREEN" />
          <SignalLegendItem phase="cross_red" label="Cross-traffic HELD" />
        </div>
      </div>
    </div>
  )
}

function VehicleChip({ type }) {
  const c = VEHICLE_COLORS[type] || '#00d2be'
  return <span style={{ background: `${c}20`, color: c, padding: '2px 7px', borderRadius: 3, fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: 1, border: `1px solid ${c}40` }}>{type?.slice(0, 3).toUpperCase()}</span>
}
function StatusDot({ status }) {
  const c = { emergency: 'red', delayed: 'var(--amber-bright)', 'gps-lost': 'var(--red-bright)' }
  return <div style={{ width: 7, height: 7, borderRadius: '50%', background: c[status] || 'var(--teal-bright)', animation: 'pulse-red 1.5s infinite', marginLeft: 'auto' }} />
}
function Stat({ label, value }) {
  return <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
    <span style={{ fontSize: 9, color: 'var(--text-secondary)', fontWeight: 700, letterSpacing: 1 }}>{label}</span>
    <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{value}</span>
  </div>
}
function LegendItem({ color, label }) {
  return <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-secondary)' }}>
    <div style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />{label}
  </div>
}

/** Mini 3-light signal icon in legend */
function SignalLegendItem({ phase, label }) {
  const pc = PHASE_COLORS[phase] || PHASE_COLORS.red
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-secondary)' }}>
      <div style={{
        display: 'flex', flexDirection: 'column', gap: 1, padding: '2px 3px',
        background: '#0d1520', border: `1px solid ${pc.border}44`, borderRadius: 3
      }}>
        {['r','y','g'].map(k => (
          <div key={k} style={{
            width: 5, height: 5, borderRadius: '50%',
            background: pc[k],
            boxShadow: (
              (phase === 'red'||phase === 'cross_red') && k==='r' ||
              phase === 'green' && k==='g' ||
              phase === 'override' && k==='g' ||
              phase === 'yellow' && k==='y'
            ) ? `0 0 4px ${pc[k]}` : 'none'
          }}/>
        ))}
      </div>
      {label}
    </div>
  )
}

/** Tiny phase dot for sidebar signal list */
function SignalPhaseDot({ overridden, crossBlocked, signalId }) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 500)
    return () => clearInterval(id)
  }, [])

  if (overridden)   return <span style={{ width:7, height:7, borderRadius:'50%', background:'#00ff88', boxShadow:'0 0 5px #00ff88', display:'inline-block', flexShrink:0 }}/>
  if (crossBlocked) return <span style={{ width:7, height:7, borderRadius:'50%', background:'#ff1a1a', boxShadow:'0 0 5px #ff1a1a', display:'inline-block', flexShrink:0 }}/>

  // Compute normal phase
  let h = 0
  for (let i = 0; i < signalId.length; i++) h = (h * 31 + signalId.charCodeAt(i)) >>> 0
  const offsetMs = h % (CYCLE_TOTAL * 1000)
  const cycleStart = Date.now() - offsetMs
  const { phase } = getCyclePhase(cycleStart)
  const dotColors = { red: '#ff3a3a', green: '#00d2be', yellow: '#ffcc00' }
  const col = dotColors[phase] || '#888'
  return <span style={{ width:7, height:7, borderRadius:'50%', background:col, boxShadow:`0 0 4px ${col}88`, display:'inline-block', flexShrink:0 }}/>
}
