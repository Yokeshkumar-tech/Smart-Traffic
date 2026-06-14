/**
 * ReplayPage.jsx — OpenStreetMap version (no API key)
 *
 * Replaces Google Maps with react-leaflet + OSM tiles.
 * Same replay functionality: GPS trail animation, timeline scrubber, impact panel.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { MapContainer, TileLayer, Marker, Polyline, useMap } from 'react-leaflet'
import L from 'leaflet'
import api from '../api/axios'
import styles from './ReplayPage.module.css'
import { Play, Pause, SkipBack, SkipForward, ArrowLeft, Clock, Zap, Navigation, Radio } from 'lucide-react'

const VEHICLE_COLORS = { ambulance: '#ff3a5c', fire: '#ff6b35', police: '#4a9fff' }

const fmtTime = (seconds) => {
  if (!seconds || seconds <= 0) return '0s'
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}
const fmtDuration = (ms) => {
  const s = Math.floor((ms || 0) / 1000)
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`
}

// Vehicle marker icon
const makeVehicleIcon = (color, rotation = 0) => L.divIcon({
  className: '',
  html: `<div style="
    width:28px;height:28px;border-radius:50%;
    background:${color};border:2px solid #fff;
    display:flex;align-items:center;justify-content:center;
    box-shadow:0 0 8px ${color}99;
    transform:rotate(${rotation}deg);
    font-size:14px;
  ">🚑</div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
})

const makeDestIcon = (color) => L.divIcon({
  className: '',
  html: `<div style="
    width:20px;height:20px;border-radius:50%;
    background:${color};border:3px solid #fff;
    box-shadow:0 0 10px ${color};
  "></div>`,
  iconSize: [20, 20],
  iconAnchor: [10, 10],
})

// Component to fly map to vehicle position
function FlyToVehicle({ position }) {
  const map = useMap()
  useEffect(() => {
    if (position) map.panTo(position, { animate: true, duration: 0.5 })
  }, [position])
  return null
}

export default function ReplayPage() {
  const { id }  = useParams()
  const navigate = useNavigate()

  const [session, setSession]   = useState(null)
  const [loading, setLoading]   = useState(true)
  const [playing, setPlaying]   = useState(false)
  const [frameIdx, setFrameIdx] = useState(0)
  const [speed, setSpeed]       = useState(10)

  const playRef  = useRef(null)
  const frameRef = useRef(0)

  useEffect(() => { fetchSession() }, [id])

  const fetchSession = async () => {
    try {
      const res = await api.get(`/api/admin/sessions/${id}/replay`)
      setSession(res.data.data)
    } catch (e) { console.error(e) }
    finally { setLoading(false) }
  }

  const goToFrame = useCallback((idx) => {
    if (!session?.gpsHistory?.length) return
    const clamped = Math.max(0, Math.min(idx, session.gpsHistory.length - 1))
    frameRef.current = clamped
    setFrameIdx(clamped)
  }, [session])

  // Playback loop
  useEffect(() => {
    if (!playing || !session) return
    playRef.current = setInterval(() => {
      const next = frameRef.current + 1
      if (next >= session.gpsHistory.length) {
        setPlaying(false)
        clearInterval(playRef.current)
        return
      }
      goToFrame(next)
    }, 1000 / speed)
    return () => clearInterval(playRef.current)
  }, [playing, speed, session, goToFrame])

  if (loading) return (
    <div className={styles.loading}>
      <div className={styles.spinner} />
      <p>Loading replay...</p>
    </div>
  )

  if (!session) return (
    <div className={styles.loading}>
      <p>Session not found</p>
      <button onClick={() => navigate('/sessions')}>Back</button>
    </div>
  )

  const history     = session.gpsHistory || []
  const current     = history[frameIdx]
  const color       = VEHICLE_COLORS[session.vehicleType] || '#00d2be'
  const totalFrames = history.length

  const startMs    = session.startTime ? new Date(session.startTime).getTime() : 0
  const currentMs  = current ? new Date(current.timestamp).getTime() : startMs
  const elapsed    = currentMs - startMs

  const timeSaved  = session.timeSavedSeconds || 0
  const normalEta  = session.normalTrafficEtaSeconds || 0
  const pctFaster  = normalEta > 0 && timeSaved > 0
    ? Math.round((timeSaved / normalEta) * 100) : 0

  // Full trail (faint)
  const fullTrail    = history.map(p => [p.lat, p.lng])
  // Trail up to current frame (bright)
  const activeTrail  = history.slice(0, frameIdx + 1).map(p => [p.lat, p.lng])
  const vehiclePos   = current ? [current.lat, current.lng] : null
  const destPos      = [session.destinationLat, session.destinationLng]
  const initialCenter= history[0] ? [history[0].lat, history[0].lng] : destPos

  return (
    <div className={styles.page}>
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className={styles.header}>
        <button className={styles.backBtn} onClick={() => navigate('/sessions')}>
          <ArrowLeft size={16} /> Sessions
        </button>
        <div className={styles.headerInfo}>
          <span className={styles.vehicleChip} style={{ background:`${color}20`, color, borderColor:`${color}40` }}>
            {session.vehicleType?.toUpperCase()}
          </span>
          <span className={styles.driverName}>{session.driver?.name}</span>
          <span className={styles.destName}>→ {session.destinationName}</span>
        </div>
        <div className={styles.speedControls}>
          {[1, 5, 10, 20].map(s => (
            <button key={s} className={`${styles.speedBtn} ${speed===s ? styles.speedBtnActive : ''}`} onClick={() => setSpeed(s)}>{s}×</button>
          ))}
        </div>
      </div>

      <div className={styles.body}>
        {/* ── OSM Map ────────────────────────────────────────────────────── */}
        <div className={styles.mapWrap}>
          <MapContainer center={initialCenter} zoom={15} style={{height:'100%',width:'100%'}} zoomControl={true}>
            <TileLayer
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            />

            {vehiclePos && <FlyToVehicle position={vehiclePos} />}

            {/* Full ghost trail */}
            {fullTrail.length > 1 && (
              <Polyline positions={fullTrail} pathOptions={{ color, weight: 2, opacity: 0.2, dashArray: '4 4' }} />
            )}

            {/* Active trail up to current frame */}
            {activeTrail.length > 1 && (
              <Polyline positions={activeTrail} pathOptions={{ color, weight: 4, opacity: 0.9 }} />
            )}

            {/* Vehicle marker */}
            {vehiclePos && (
              <Marker position={vehiclePos} icon={makeVehicleIcon(color)}>
              </Marker>
            )}

            {/* Destination marker */}
            <Marker position={destPos} icon={makeDestIcon(color)} />
          </MapContainer>
        </div>

        {/* ── Side panel ───────────────────────────────────────────────── */}
        <div className={styles.panel}>
          <div className={styles.impactCard}>
            <div className={styles.impactTitle}>SESSION IMPACT</div>
            <div className={styles.impactMain} style={{ color }}>
              {timeSaved > 0 ? fmtTime(timeSaved) : '—'}
            </div>
            <div className={styles.impactSub}>saved vs normal traffic</div>
            {pctFaster > 0 && <div className={styles.impactPct}>{pctFaster}% faster</div>}
            <div className={styles.impactRow}>
              <span className={styles.impactStat}><Radio size={11} /> {session.signalsClearedCount||0} signals cleared</span>
              <span className={styles.impactStat}><Navigation size={11} /> {session.peakSpeedKmh||0} km/h peak</span>
            </div>
          </div>

          <div className={styles.frameStats}>
            <div className={styles.statRow}>
              <Clock size={13} color="#8a9bb0" />
              <span className={styles.statLabel}>Elapsed</span>
              <span className={styles.statVal}>{fmtDuration(elapsed)}</span>
            </div>
            <div className={styles.statRow}>
              <Zap size={13} color="#f0a500" />
              <span className={styles.statLabel}>Speed</span>
              <span className={styles.statVal}>{current?.speed||0} km/h</span>
            </div>
            <div className={styles.statRow}>
              <span className={styles.statLabel}>Frame</span>
              <span className={styles.statVal}>{frameIdx+1} / {totalFrames}</span>
            </div>
          </div>

          {normalEta > 0 && (
            <div className={styles.comparisonCard}>
              <div className={styles.compLabel}>Normal traffic ETA</div>
              <div className={styles.compVal} style={{color:'#ff3a5c'}}>{fmtTime(normalEta)}</div>
              <div className={styles.compLabel}>Actual duration</div>
              <div className={styles.compVal} style={{color:'#2ecc71'}}>{fmtTime(session.actualDurationSeconds)}</div>
            </div>
          )}
        </div>
      </div>

      {/* ── Timeline scrubber ──────────────────────────────────────────── */}
      <div className={styles.timeline}>
        <button className={styles.ctrlBtn} onClick={() => goToFrame(0)}><SkipBack size={16} /></button>
        <button className={styles.ctrlBtn} onClick={() => goToFrame(frameIdx - Math.max(1, Math.floor(totalFrames/20)))}>◀</button>
        <button className={`${styles.ctrlBtn} ${styles.playBtn}`} style={{background:color}} onClick={() => setPlaying(p => !p)}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button className={styles.ctrlBtn} onClick={() => goToFrame(frameIdx + Math.max(1, Math.floor(totalFrames/20)))}>▶</button>
        <button className={styles.ctrlBtn} onClick={() => goToFrame(totalFrames-1)}><SkipForward size={16} /></button>
        <input
          type="range"
          className={styles.scrubber}
          min={0} max={totalFrames-1} value={frameIdx}
          onChange={e => { setPlaying(false); goToFrame(parseInt(e.target.value)) }}
          style={{'--track-color': color}}
        />
        <span className={styles.timeLabel}>{fmtDuration(elapsed)}</span>
      </div>
    </div>
  )
}
