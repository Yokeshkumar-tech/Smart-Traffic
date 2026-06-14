import { useState, useEffect } from 'react'
import api from '../api/axios'
import { useSocket } from '../context/SocketContext'
import styles from './SignalsPage.module.css'
import { Radio, Plus, X, MapPin, Wifi, WifiOff, Zap, Trash2, ToggleLeft, ToggleRight } from 'lucide-react'

export default function SignalsPage() {
  const { signalOverrides } = useSocket()
  const [signals, setSignals]   = useState([])
  const [loading, setLoading]   = useState(true)
  const [showForm, setShowForm] = useState(false)

  useEffect(() => { fetchSignals() }, [])

  const fetchSignals = async () => {
    setLoading(true)
    try {
      const res = await api.get('/api/admin/signals')
      setSignals(res.data.data.signals)
    } catch (e) {} finally { setLoading(false) }
  }

  const handleDelete = async (id, signalId) => {
    if (!confirm(`Remove signal ${signalId}?`)) return
    try { await api.delete(`/api/admin/signals/${id}`); fetchSignals() } catch (e) {}
  }

  const handleToggleActive = async (id, current) => {
    try {
      await api.put(`/api/admin/signals/${id}`, { isActive: !current })
      fetchSignals()
    } catch (e) {}
  }

  const overriddenCount = Object.keys(signalOverrides).length
  const activeCount     = signals.filter(s => s.isActive).length

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Traffic Signals</h1>
          <p className={styles.sub}>{signals.length} registered · {activeCount} active{overriddenCount > 0 && <span className={styles.overridePill}>{overriddenCount} overridden</span>}</p>
        </div>
        <button className={styles.addBtn} onClick={() => setShowForm(true)}>
          <Plus size={14} /> Register Signal
        </button>
      </div>

      {/* Status summary bar */}
      <div className={styles.summaryBar}>
        <SummaryCard icon={<Radio size={16}/>}   label="Total Registered" value={signals.length}    color="teal"  />
        <SummaryCard icon={<Wifi size={16}/>}    label="Active Devices"   value={activeCount}        color="green" />
        <SummaryCard icon={<WifiOff size={16}/>} label="Inactive"         value={signals.length - activeCount} color="dim" />
        <SummaryCard icon={<Zap size={16}/>}     label="Currently Overridden" value={overriddenCount} color={overriddenCount > 0 ? 'amber' : 'dim'} />
      </div>

      {/* Signal grid */}
      {loading ? (
        <div className={styles.loading}>Loading signals…</div>
      ) : signals.length === 0 ? (
        <div className={styles.empty}>
          <Radio size={40} opacity={0.15}/>
          <p>No signals registered yet</p>
          <p className={styles.emptySub}>Register ESP32 devices to enable traffic override</p>
        </div>
      ) : (
        <div className={styles.grid}>
          {signals.map(sig => {
            const overridden = !!signalOverrides[sig.signalId]
            return (
              <SignalCard
                key={sig._id}
                signal={sig}
                overridden={overridden}
                onDelete={() => handleDelete(sig._id, sig.signalId)}
                onToggle={() => handleToggleActive(sig._id, sig.isActive)}
              />
            )
          })}
        </div>
      )}

      {showForm && (
        <RegisterSignalModal
          onClose={() => { setShowForm(false); fetchSignals() }}
        />
      )}
    </div>
  )
}

/* ── Signal card ───────────────────────────────────────── */
function SignalCard({ signal, overridden, onDelete, onToggle }) {
  return (
    <div className={`${styles.card} ${overridden ? styles.cardOverridden : ''} ${!signal.isActive ? styles.cardInactive : ''}`}>
      {/* Card header */}
      <div className={styles.cardHeader}>
        <div className={styles.signalIdBadge}>
          <Radio size={12} />
          {signal.signalId}
        </div>
        <div className={styles.cardActions}>
          <button className={styles.toggleBtn} onClick={onToggle} title={signal.isActive ? 'Deactivate' : 'Activate'}>
            {signal.isActive
              ? <ToggleRight size={18} color="var(--teal-bright)" />
              : <ToggleLeft  size={18} color="var(--text-muted)" />
            }
          </button>
          <button className={styles.deleteBtn} onClick={onDelete}>
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* Signal name */}
      <div className={styles.signalName}>{signal.name || signal.signalId}</div>

      {/* Override status */}
      <div className={`${styles.statusRow} ${overridden ? styles.statusOverridden : ''}`}>
        <div className={`${styles.statusDot} ${overridden ? styles.dotOverridden : signal.isActive ? styles.dotActive : styles.dotInactive}`} />
        <span className={styles.statusLabel}>
          {overridden ? '🟢 OVERRIDE ACTIVE' : signal.isActive ? 'NORMAL CYCLE' : 'INACTIVE'}
        </span>
        {overridden && <span className={styles.overrideFlash}>LIVE</span>}
      </div>

      {/* Coordinates */}
      <div className={styles.coords}>
        <MapPin size={11} color="var(--text-muted)" />
        <span className="mono">{signal.latitude?.toFixed(5)}, {signal.longitude?.toFixed(5)}</span>
      </div>

      {/* Facing bearing */}
      <div className={styles.coords}>
        <span style={{fontSize:11, color: signal.facingBearing != null ? 'var(--teal-bright)' : 'var(--red-bright)'}}>
          {signal.facingBearing != null
            ? `↗ ${signal.facingBearing}° facing`
            : '⚠ No bearing set — all signals at junction may go green'}
        </span>
      </div>

      {/* MQTT topic */}
      <div className={styles.topicRow}>
        <span className={styles.topicLabel}>TOPIC</span>
        <span className={`${styles.topicValue} mono`}>{signal.mqttTopic}</span>
      </div>

      {/* Last override */}
      {signal.lastOverrideAt && (
        <div className={styles.lastOverride}>
          Last override: {new Date(signal.lastOverrideAt).toLocaleString()}
        </div>
      )}
    </div>
  )
}

/* ── Register modal ────────────────────────────────────── */
function RegisterSignalModal({ onClose }) {
  const [form, setForm] = useState({ signalId: '', name: '', latitude: '', longitude: '', facingBearing: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState('')
  const [success, setSuccess] = useState(false)

  const handleSubmit = async e => {
    e.preventDefault()
    setLoading(true); setError('')
    try {
      await api.post('/api/admin/signals', {
        signalId:      form.signalId.toUpperCase(),
        name:          form.name,
        latitude:      parseFloat(form.latitude),
        longitude:     parseFloat(form.longitude),
        facingBearing: form.facingBearing !== '' ? parseFloat(form.facingBearing) : null,
      })
      setSuccess(true)
      setTimeout(onClose, 1200)
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to register signal.')
    } finally { setLoading(false) }
  }

  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <span>Register New Signal</span>
          <button onClick={onClose} className={styles.closeModal}><X size={16}/></button>
        </div>

        {success ? (
          <div className={styles.successState}>
            <Radio size={36} color="var(--teal-bright)" />
            <p>Signal registered!</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className={styles.modalForm}>
            {error && <div className={styles.formError}>{error}</div>}

            <div className={styles.formGrid}>
              <Field label="SIGNAL ID *">
                <input className={styles.formInput} value={form.signalId} onChange={e => setForm(f=>({...f,signalId:e.target.value}))} placeholder="SIG-001" required />
              </Field>
              <Field label="LOCATION NAME">
                <input className={styles.formInput} value={form.name} onChange={e => setForm(f=>({...f,name:e.target.value}))} placeholder="MG Road Junction" />
              </Field>
              <Field label="LATITUDE *">
                <input className={styles.formInput} type="number" step="any" value={form.latitude} onChange={e => setForm(f=>({...f,latitude:e.target.value}))} placeholder="13.0827" required />
              </Field>
              <Field label="LONGITUDE *">
                <input className={styles.formInput} type="number" step="any" value={form.longitude} onChange={e => setForm(f=>({...f,longitude:e.target.value}))} placeholder="80.2707" required />
              </Field>
              <Field label="FACING BEARING (0–359°)" hint="Direction traffic flows through this signal. 0=North 90=East 180=South 270=West. Required to prevent crossing signals from turning green.">
                <input className={styles.formInput} type="number" min="0" max="359" step="1" value={form.facingBearing} onChange={e => setForm(f=>({...f,facingBearing:e.target.value}))} placeholder="e.g. 90 for eastbound" />
              </Field>
            </div>

            <div className={styles.mqttPreview}>
              <span className={styles.mqttLabel}>AUTO MQTT TOPIC</span>
              <span className="mono">{form.signalId ? `traffic/signal/${form.signalId.toUpperCase()}` : 'traffic/signal/SIG-XXX'}</span>
            </div>

            <div className={styles.flashNote}>
              ⚡ Flash your ESP32 with Signal ID <strong>{form.signalId ? form.signalId.toUpperCase() : 'SIG-XXX'}</strong> before registering.
            </div>

            <button type="submit" className={styles.submitBtn} disabled={loading}>
              {loading ? 'Registering…' : 'Register Signal'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}

function Field({ label, hint, children }) {
  return (
    <div className={styles.formField}>
      <label className={styles.formLabel}>{label}</label>
      {children}
      {hint && <div style={{fontSize:11, color:'var(--text-muted)', marginTop:4, lineHeight:1.4}}>{hint}</div>}
    </div>
  )
}

function SummaryCard({ icon, label, value, color }) {
  const colors = { teal:'var(--teal-bright)', green:'var(--green-bright)', amber:'var(--amber-bright)', dim:'var(--text-muted)' }
  const c = colors[color] || 'var(--text-muted)'
  return (
    <div className={styles.summaryCard}>
      <div style={{ color: c, opacity: 0.8 }}>{icon}</div>
      <div style={{ fontFamily:'var(--font-mono)', fontSize:22, fontWeight:700, color:c }}>{value}</div>
      <div style={{ fontSize:11, color:'var(--text-muted)' }}>{label}</div>
    </div>
  )
}
