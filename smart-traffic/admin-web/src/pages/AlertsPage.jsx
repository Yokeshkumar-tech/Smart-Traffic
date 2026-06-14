import { useState, useEffect } from 'react'
import api from '../api/axios'
import { useSocket } from '../context/SocketContext'
import styles from './AlertsPage.module.css'
import { AlertTriangle, WifiOff, StopCircle, ParkingCircle, CheckCheck, Clock, Filter } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'

const TYPE_META = {
  delay:                  { icon: AlertTriangle,  color: 'amber',  label: 'Delay'         },
  'gps-lost':             { icon: WifiOff,        color: 'red',    label: 'GPS Lost'       },
  idle:                   { icon: ParkingCircle,  color: 'orange', label: 'Vehicle Idle'   },
  'signal-failure':       { icon: StopCircle,     color: 'red',    label: 'Signal Failure' },
  'session-auto-stopped': { icon: StopCircle,     color: 'red',    label: 'Auto-Stopped'   },
}

export default function AlertsPage() {
  const { alerts: liveAlerts, unreadCount } = useSocket()
  const [dbAlerts, setDbAlerts]   = useState([])
  const [total, setTotal]         = useState(0)
  const [page, setPage]           = useState(1)
  const [filter, setFilter]       = useState('all') // all | unread | delay | gps-lost
  const [loading, setLoading]     = useState(true)

  useEffect(() => { fetchAlerts() }, [page, filter])

  const fetchAlerts = async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page, limit: 15 })
      if (filter === 'unread') params.set('read', 'false')
      else if (filter !== 'all') params.set('type', filter)
      const res = await api.get(`/api/admin/alerts?${params}`)
      setDbAlerts(res.data.data.alerts)
      setTotal(res.data.data.total)
    } catch (e) {} finally { setLoading(false) }
  }

  const markRead = async (id) => {
    try { await api.patch(`/api/admin/alerts/${id}/read`); fetchAlerts() } catch (e) {}
  }
  const markAllRead = async () => {
    try { await api.post('/api/admin/alerts/mark-all-read'); fetchAlerts() } catch (e) {}
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Alert History</h1>
          <p className={styles.sub}>{unreadCount > 0 ? <><span className={styles.unreadBadge}>{unreadCount} unread</span> alerts require attention</> : 'All alerts reviewed'}</p>
        </div>
        {unreadCount > 0 && (
          <button className={styles.markAllBtn} onClick={markAllRead}>
            <CheckCheck size={14} /> Mark all read
          </button>
        )}
      </div>

      {/* Live alert banner */}
      {liveAlerts.filter(a => !a.seen).length > 0 && (
        <div className={styles.liveBanner}>
          <div className="live-dot red" />
          <span>{liveAlerts.filter(a => !a.seen).length} new alert{liveAlerts.filter(a=>!a.seen).length>1?'s':''} in this session</span>
        </div>
      )}

      {/* Filters */}
      <div className={styles.filters}>
        <Filter size={13} color="var(--text-muted)" />
        {['all','unread','delay','gps-lost','idle','signal-failure'].map(f => (
          <button
            key={f}
            className={`${styles.filterBtn} ${filter === f ? styles.filterActive : ''}`}
            onClick={() => { setFilter(f); setPage(1) }}
          >
            {f === 'all'             ? 'All'
           : f === 'unread'         ? 'Unread'
           : f === 'delay'          ? 'Delay'
           : f === 'gps-lost'       ? 'GPS Lost'
           : f === 'idle'           ? 'Idle'
           : f === 'signal-failure' ? 'Signal Failure'
           : f}
          </button>
        ))}
      </div>

      {/* Alert list */}
      <div className={styles.alertList}>
        {loading ? (
          <div className={styles.loading}>Loading alerts…</div>
        ) : dbAlerts.length === 0 ? (
          <div className={styles.empty}>
            <AlertTriangle size={36} opacity={0.2} />
            <p>No alerts found</p>
          </div>
        ) : (
          dbAlerts.map(alert => <AlertRow key={alert._id} alert={alert} onMarkRead={markRead} />)
        )}
      </div>

      {/* Pagination */}
      {total > 15 && (
        <div className={styles.pagination}>
          <button disabled={page===1} onClick={()=>setPage(p=>p-1)} className={styles.pgBtn}>← Previous</button>
          <span className={styles.pgInfo}>{page} / {Math.ceil(total/15)}</span>
          <button disabled={page>=Math.ceil(total/15)} onClick={()=>setPage(p=>p+1)} className={styles.pgBtn}>Next →</button>
        </div>
      )}
    </div>
  )
}

function AlertRow({ alert, onMarkRead }) {
  const meta  = TYPE_META[alert.type] || TYPE_META.delay
  const Icon  = meta.icon
  const color = meta.color

  return (
    <div className={`${styles.alertRow} ${!alert.read ? styles.alertUnread : ''} ${styles[`alert_${color}`]}`}>
      <div className={styles.alertIconWrap}>
        <Icon size={16} />
      </div>
      <div className={styles.alertBody}>
        <div className={styles.alertHeader}>
          <span className={`${styles.alertType} ${styles[`type_${color}`]}`}>{meta.label.toUpperCase()}</span>
          {alert.driver && (
            <span className={styles.alertDriver}>
              {alert.driver.name} · <span className="mono">{alert.driver.driverId}</span>
            </span>
          )}
          {!alert.read && <span className={styles.unreadDot} />}
        </div>
        <p className={styles.alertMsg}>{alert.message}</p>
        <div className={styles.alertMeta}>
          <Clock size={11} />
          {alert.createdAt && formatDistanceToNow(new Date(alert.createdAt), { addSuffix: true })}
          {alert.metadata?.overdueMinutes && <span> · {alert.metadata.overdueMinutes}m overdue</span>}
          {alert.metadata?.distanceMeters && <span> · {Math.round(alert.metadata.distanceMeters)}m from dest</span>}
        </div>
      </div>
      {!alert.read && (
        <button className={styles.readBtn} onClick={() => onMarkRead(alert._id)} title="Mark as read">
          <CheckCheck size={14} />
        </button>
      )}
    </div>
  )
}
