import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api/axios'
import { useSocket } from '../context/SocketContext'
import styles from './SessionsPage.module.css'
import {
  Activity, MapPin, Clock, Gauge, StopCircle,
  ChevronRight, X, Navigation, Radio, Play
} from 'lucide-react'
import { formatDistanceToNow, format } from 'date-fns'

const STATUS_META = {
  emergency: { label: 'LIVE',      color: 'red',   bg: 'var(--red-dim)' },
  delayed:   { label: 'DELAYED',   color: 'amber', bg: 'var(--amber-faint)' },
  'gps-lost':{ label: 'GPS LOST',  color: 'red',   bg: 'var(--red-faint)' },
  completed: { label: 'COMPLETED', color: 'teal',  bg: 'var(--teal-faint)' },
  idle:      { label: 'IDLE',      color: 'dim',   bg: 'transparent' },
}

export default function SessionsPage() {
  const navigate = useNavigate()
  const { activeSessions, stopSession } = useSocket()
  const [sessions, setSessions]   = useState([])
  const [total, setTotal]         = useState(0)
  const [page, setPage]           = useState(1)
  const [statusFilter, setStatus] = useState('all')
  const [loading, setLoading]     = useState(true)
  const [detail, setDetail]       = useState(null) // selected session for detail panel

  useEffect(() => { fetchSessions() }, [page, statusFilter])

  const fetchSessions = async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page, limit: 12 })
      if (statusFilter !== 'all') params.set('status', statusFilter)
      const res = await api.get(`/api/admin/sessions?${params}`)
      setSessions(res.data.data.sessions)
      setTotal(res.data.data.total)
    } catch (e) {} finally { setLoading(false) }
  }

  const openDetail = async (sessionId) => {
    try {
      const res = await api.get(`/api/admin/sessions/${sessionId}`)
      setDetail(res.data.data)
    } catch (e) {}
  }

  const handleAdminStop = async (sessionId) => {
    if (!confirm('Force-stop this session and revert all signals?')) return
    try {
      await api.post(`/api/admin/sessions/${sessionId}/stop`)
      fetchSessions()
      if (detail?.session?._id === sessionId) setDetail(null)
    } catch (e) {}
  }

  const liveIds = new Set(Object.keys(activeSessions))
  const activeCount = Object.values(activeSessions).length

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Sessions</h1>
          <p className={styles.sub}>{total} total sessions{activeCount > 0 && <span className={styles.livePill}>{activeCount} live</span>}</p>
        </div>
      </div>

      {/* Live sessions strip */}
      {activeCount > 0 && (
        <div className={styles.liveStrip}>
          <div className={styles.liveStripTitle}>
            <div className="live-dot red" /> Active Sessions
          </div>
          <div className={styles.liveCards}>
            {Object.values(activeSessions).map(s => (
              <LiveCard key={s.sessionId} session={s} onStop={() => handleAdminStop(s.sessionId)} onDetail={() => openDetail(s.sessionId)} />
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className={styles.filters}>
        {['all','emergency','completed','delayed','gps-lost'].map(f => (
          <button
            key={f}
            className={`${styles.filterBtn} ${statusFilter === f ? styles.filterActive : ''}`}
            onClick={() => { setStatus(f); setPage(1) }}
          >
            {f === 'all' ? 'All' : STATUS_META[f]?.label || f}
          </button>
        ))}
      </div>

      {/* Session table */}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              {['Driver','Type','Destination','Start Time','Duration','Status',''].map(h => (
                <th key={h} className={styles.th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className={styles.center}>Loading…</td></tr>
            ) : sessions.length === 0 ? (
              <tr><td colSpan={7} className={styles.center}>No sessions found</td></tr>
            ) : sessions.map(s => {
              const meta  = STATUS_META[s.status] || STATUS_META.idle
              const isLive = liveIds.has(s._id?.toString())
              const dur   = s.startTime && s.endTime
                ? Math.round((new Date(s.endTime) - new Date(s.startTime)) / 60000)
                : s.startTime ? Math.round((Date.now() - new Date(s.startTime)) / 60000) : null

              return (
                <tr key={s._id} className={`${styles.tr} ${isLive ? styles.trLive : ''}`}>
                  <td className={styles.td}>
                    <div className={styles.driverCell}>
                      <div className={styles.driverAvatar}>{s.driver?.name?.[0] || '?'}</div>
                      <div>
                        <div className={styles.driverName}>{s.driver?.name || '—'}</div>
                        <div className={styles.driverId}>{s.driver?.driverId || '—'}</div>
                      </div>
                    </div>
                  </td>
                  <td className={styles.td}><VehicleChip type={s.driver?.authorizedVehicleType || s.vehicleType} /></td>
                  <td className={styles.td}>
                    <div className={styles.destCell}>
                      <MapPin size={12} color="var(--text-muted)" />
                      <span>{s.destinationName || '—'}</span>
                    </div>
                  </td>
                  <td className={styles.td}>
                    <div className={styles.timeCell}>
                      {s.startTime ? format(new Date(s.startTime), 'dd MMM, HH:mm') : '—'}
                    </div>
                  </td>
                  <td className={styles.td}>
                    <span className={styles.mono}>{dur != null ? `${dur}m` : '—'}</span>
                  </td>
                  <td className={styles.td}>
                    <StatusBadge status={s.status} live={isLive} />
                  </td>
                  <td className={styles.td}>
                    <div className={styles.rowActions}>
                      <button className={styles.detailBtn} onClick={() => openDetail(s._id)}>
                        <ChevronRight size={14} />
                      </button>
                      {['emergency','delayed','gps-lost'].includes(s.status) && (
                        <button className={styles.stopBtn} onClick={() => handleAdminStop(s._id)} title="Force stop">
                          <StopCircle size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {total > 12 && (
        <div className={styles.pagination}>
          <button disabled={page===1} onClick={() => setPage(p=>p-1)} className={styles.pgBtn}>← Prev</button>
          <span className={styles.pgInfo}>Page {page} of {Math.ceil(total/12)}</span>
          <button disabled={page>=Math.ceil(total/12)} onClick={() => setPage(p=>p+1)} className={styles.pgBtn}>Next →</button>
        </div>
      )}

      {/* Detail panel */}
      {detail && (
        <SessionDetail
          data={detail}
          onClose={() => setDetail(null)}
          onStop={() => handleAdminStop(detail.session._id)}
        />
      )}
    </div>
  )
}

/* ── Live session card ─────────────────────────────────── */
function LiveCard({ session, onStop, onDetail }) {
  const typeColors = { ambulance:'var(--red-bright)', fire:'#ff6b35', police:'var(--blue-bright)' }
  const c = typeColors[session.vehicleType] || 'var(--teal-bright)'
  return (
    <div className={styles.liveCard} style={{ borderColor: c + '40' }}>
      <div className={styles.lcTop}>
        <span style={{ background: c+'20', color: c, padding:'2px 8px', borderRadius:4, fontFamily:'var(--font-mono)', fontSize:10, fontWeight:700, letterSpacing:1 }}>
          {session.vehicleType?.toUpperCase()}
        </span>
        <div className="live-dot red" style={{marginLeft:'auto'}} />
      </div>
      <div className={styles.lcName}>{session.driverName}</div>
      <div className={styles.lcStats}>
        {session.etaSeconds != null && <div><span>ETA</span><span className="mono">{Math.ceil(session.etaSeconds/60)}m</span></div>}
        {session.distanceMeters != null && <div><span>DIST</span><span className="mono">{session.distanceMeters >= 1000 ? (session.distanceMeters/1000).toFixed(1)+'km' : Math.round(session.distanceMeters)+'m'}</span></div>}
        <div><span>SPD</span><span className="mono">{session.speed||0}</span></div>
      </div>
      <div className={styles.lcActions}>
        <button className={styles.lcDetail} onClick={onDetail}><Navigation size={12} /> Detail</button>
        <button className={styles.lcStop}   onClick={onStop}><StopCircle size={12} /> Stop</button>
      </div>
    </div>
  )
}

/* ── Session detail side panel ─────────────────────────── */
function SessionDetail({ data, onClose, onStop }) {
  const { session, triggerLogs } = data
  const meta = STATUS_META[session.status] || STATUS_META.idle
  const isActive = ['emergency','delayed','gps-lost'].includes(session.status)
  const dur = session.startTime && session.endTime
    ? Math.round((new Date(session.endTime) - new Date(session.startTime)) / 60000)
    : session.startTime ? Math.round((Date.now() - new Date(session.startTime)) / 60000) : null

  return (
    <div className={styles.detailOverlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.detailPanel}>
        {/* Header */}
        <div className={styles.detailHeader}>
          <div>
            <div className={styles.detailTitle}>Session Detail</div>
            <div className={styles.detailId}><span className="mono">{session._id?.slice(-8)}</span></div>
          </div>
          <button className={styles.closeBtn} onClick={onClose}><X size={16} /></button>
        </div>

        <div className={styles.detailBody}>
          {/* Driver + status */}
          <div className={styles.detailCard}>
            <div className={styles.dcRow}>
              <div className={styles.dcAvatar}>{session.driver?.name?.[0] || '?'}</div>
              <div>
                <div className={styles.dcName}>{session.driver?.name}</div>
                <div className={styles.dcSub}>{session.driver?.driverId} · {session.driver?.authorizedVehicleType}</div>
              </div>
              <StatusBadge status={session.status} />
            </div>
          </div>

          {/* Stats grid */}
          <div className={styles.statsGrid}>
            <StatBox icon={<MapPin size={14} />} label="Destination" value={session.destinationName || '—'} />
            <StatBox icon={<Clock size={14} />}  label="Duration"    value={dur != null ? `${dur} min` : '—'} />
            <StatBox icon={<Clock size={14} />}  label="Started"     value={session.startTime ? format(new Date(session.startTime), 'HH:mm dd MMM') : '—'} />
            <StatBox icon={<Activity size={14}/>} label="GPS Points" value={session.gpsHistory?.length || 0} />
          </div>

          {/* Trigger logs */}
          <div className={styles.section}>
            <div className={styles.sectionTitle}><Radio size={13} /> Signal Triggers ({triggerLogs?.length || 0})</div>
            {triggerLogs?.length === 0 ? (
              <div className={styles.emptySection}>No signal triggers in this session</div>
            ) : (
              <div className={styles.logList}>
                {triggerLogs?.map((log, i) => (
                  <div key={i} className={styles.logRow}>
                    <span className={`${styles.logAction} ${log.action === 'GREEN' ? styles.logGreen : styles.logRed}`}>{log.action}</span>
                    <span className={styles.logSignal}>{log.signalId}</span>
                    <span className={styles.logMeta}>ETA {log.eta}s · {log.overrideDuration}s hold</span>
                    <span className={styles.logTime}>{log.triggerTime ? format(new Date(log.triggerTime), 'HH:mm:ss') : ''}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Admin stop */}
          {isActive && (
            <button className={styles.adminStop} onClick={onStop}>
              <StopCircle size={15} /> Force Stop Session
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ── Small reusable bits ───────────────────────────────── */
function StatusBadge({ status, live }) {
  const meta = STATUS_META[status] || STATUS_META.idle
  const colors = { red:'var(--red-bright)', amber:'var(--amber-bright)', teal:'var(--teal-bright)', dim:'var(--text-muted)' }
  const c = colors[meta.color]
  return (
    <span style={{ background: meta.bg, color: c, padding:'3px 8px', borderRadius:4, fontFamily:'var(--font-mono)', fontSize:10, fontWeight:700, letterSpacing:1, border:`1px solid ${c}30`, display:'inline-flex', alignItems:'center', gap:5 }}>
      {live && <span style={{width:5,height:5,borderRadius:'50%',background:c,animation:'pulse-red 1.5s infinite'}} />}
      {meta.label}
    </span>
  )
}
function VehicleChip({ type }) {
  const m = { ambulance:['var(--red-dim)','var(--red-bright)'], fire:['rgba(255,107,53,0.15)','#ff6b35'], police:['var(--blue-dim)','var(--blue-bright)'] }[type] || ['var(--teal-faint)','var(--teal-bright)']
  return <span style={{background:m[0],color:m[1],padding:'3px 8px',borderRadius:4,fontFamily:'var(--font-mono)',fontSize:10,fontWeight:700,letterSpacing:1,border:`1px solid ${m[1]}30`}}>{type || '—'}</span>
}
function StatBox({ icon, label, value }) {
  return (
    <div className={styles.statBox}>
      <div className={styles.statIcon}>{icon}</div>
      <div className={styles.statLabel}>{label}</div>
      <div className={styles.statValue}>{value}</div>
    </div>
  )
}
