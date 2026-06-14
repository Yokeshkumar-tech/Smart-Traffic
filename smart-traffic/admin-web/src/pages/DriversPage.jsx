import { useState, useEffect, useRef } from 'react'
import api from '../api/axios'
import styles from './DriversPage.module.css'
import { Plus, Search, Upload, X, Check, Loader, UserCheck, UserX, Trash2, Navigation } from 'lucide-react'

const VEHICLE_TYPES = ['ambulance', 'fire', 'police']
const ORS_API_KEY = 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6Ijc0NGMxYmVkZTI4ZTQyN2VhZDE2OGQ3ZTVjNTIyNDliIiwiaCI6Im11cm11cjY0In0='

const geocodeAddress = async (address, strategy = 'normal') => {
  try {
    let query = address
    if (strategy === 'regional') query = `${address}, Theni, Tamil Nadu, India`
    if (strategy === 'simplified') {
      query = address.replace(/reliance|smart|bazaar|supermarket|mall|center|centre/gi, '').trim()
      if (!query.toLowerCase().includes('theni')) query += ', Theni'
    }

    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=5&countrycodes=in`
    const res = await fetch(url, { headers: { 'User-Agent': 'SmartTrafficAdmin/1.0' } })
    const data = await res.json()

    if (!data || data.length === 0) {
      if (strategy === 'normal') return geocodeAddress(address, 'regional')
      if (strategy === 'regional') return geocodeAddress(address, 'simplified')
      return null
    }

    const searchTerms = address.toLowerCase().split(/[ ,]+/).filter(t => t.length > 2 && !['theni', 'tamil', 'nadu', 'india'].includes(t))
    const scoredResults = data.map(item => {
      const name = (item.display_name || "").toLowerCase()
      const inRegion = name.includes('theni') || name.includes('tamil nadu') || name.includes('madurai')
      const keywordMatches = searchTerms.filter(term => name.includes(term)).length
      let score = (inRegion ? 50 : 0) + (keywordMatches * 10)
      return { item, score, keywordMatches }
    }).sort((a, b) => b.score - a.score)

    const best = scoredResults[0]
    if (best.keywordMatches === 0) {
      if (strategy === 'normal') return geocodeAddress(address, 'regional')
      if (strategy === 'regional') return geocodeAddress(address, 'simplified')
    }
    if (best.score < 20) return null

    return {
      lat: parseFloat(best.item.lat),
      lng: parseFloat(best.item.lon),
      name: best.item.display_name
    }
  } catch (e) {
    console.error('Geocode error:', e)
    return null
  }
}

export default function DriversPage() {
  const [drivers, setDrivers] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [dispatchDriver, setDispatchDriver] = useState(null)

  useEffect(() => { fetchDrivers() }, [page])

  const fetchDrivers = async () => {
    setLoading(true)
    try {
      const res = await api.get(`/api/admin/drivers?page=${page}&limit=10`)
      setDrivers(res.data.data.drivers)
      setTotal(res.data.data.total)
    } catch (e) { }
    finally { setLoading(false) }
  }

  const filtered = drivers.filter(d =>
    d.name.toLowerCase().includes(search.toLowerCase()) ||
    d.driverId.toLowerCase().includes(search.toLowerCase())
  )

  const handleDelete = async (id, driverId) => {
    if (!confirm(`Delete driver ${driverId}? This cannot be undone.`)) return
    try { await api.delete(`/api/admin/drivers/${id}`); fetchDrivers() } catch (e) { }
  }

  const handleToggleStatus = async (id, current) => {
    const next = current === 'active' ? 'inactive' : 'active'
    try { await api.patch(`/api/admin/drivers/${id}/status`, { status: next }); fetchDrivers() } catch (e) { }
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Driver Management</h1>
          <p className={styles.sub}>{total} registered driver{total !== 1 ? 's' : ''}</p>
        </div>
        <button className={styles.addBtn} onClick={() => setShowForm(true)}>
          <Plus size={15} /> New Driver
        </button>
      </div>

      {/* Search */}
      <div className={styles.searchBar}>
        <Search size={14} className={styles.searchIcon} />
        <input
          className={styles.searchInput}
          placeholder="Search by name or Driver ID…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        {search && <button className={styles.clearSearch} onClick={() => setSearch('')}><X size={12} /></button>}
      </div>

      {/* Table */}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              {['Driver ID', 'Name', 'Vehicle', 'Email', 'Status', 'Actions'].map(h => (
                <th key={h} className={styles.th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className={styles.loadingCell}><Loader size={20} className={styles.spin} /></td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={6} className={styles.emptyCell}>No drivers found</td></tr>
            ) : (
              filtered.map(d => (
                <tr key={d._id} className={styles.tr}>
                  <td className={styles.td}><span className={styles.idChip}>{d.driverId}</span></td>
                  <td className={styles.td}>
                    <div className={styles.nameCell}>
                      <div className={styles.avatar}>{d.name[0].toUpperCase()}</div>
                      <div>
                        <div className={styles.name}>{d.name}</div>
                        <div className={styles.phone}>{d.phone || '—'}</div>
                      </div>
                    </div>
                  </td>
                  <td className={styles.td}><VehicleChip type={d.authorizedVehicleType} /></td>
                  <td className={styles.td}><span className={styles.email}>{d.email}</span></td>
                  <td className={styles.td}><StatusChip status={d.status} /></td>
                  <td className={styles.td}>
                    <div className={styles.actions}>
                      <button
                        className={`${styles.actionBtn} ${d.status === 'active' ? styles.btnDeactivate : styles.btnActivate}`}
                        onClick={() => handleToggleStatus(d._id, d.status)}
                        title={d.status === 'active' ? 'Deactivate' : 'Activate'}
                      >
                        {d.status === 'active' ? <UserX size={13} /> : <UserCheck size={13} />}
                      </button>
                      <button
                        className={styles.actionBtn}
                        style={{ color: 'var(--teal-bright)', background: 'var(--teal-faint)' }}
                        onClick={() => setDispatchDriver(d)}
                        title="Dispatch Emergency Session"
                      >
                        <Navigation size={13} />
                      </button>
                      <button className={`${styles.actionBtn} ${styles.btnDelete}`} onClick={() => handleDelete(d._id, d.driverId)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {total > 10 && (
        <div className={styles.pagination}>
          <button disabled={page === 1} onClick={() => setPage(p => p - 1)} className={styles.pgBtn}>← Prev</button>
          <span className={styles.pgInfo}>Page {page} of {Math.ceil(total / 10)}</span>
          <button disabled={page >= Math.ceil(total / 10)} onClick={() => setPage(p => p + 1)} className={styles.pgBtn}>Next →</button>
        </div>
      )}

      {/* Create driver modal */}
      {showForm && <CreateDriverModal onClose={() => { setShowForm(false); fetchDrivers() }} />}

      {/* Dispatch Modal */}
      {dispatchDriver && <DispatchModal driver={dispatchDriver} onClose={() => setDispatchDriver(null)} />}
    </div>
  )
}

function DispatchModal({ driver, onClose }) {
  const [patientAddress, setPatientAddress] = useState('Central Mall, Bangalore')
  const [hospitalAddress, setHospitalAddress] = useState('City Hospital, Bangalore')

  const [loading, setLoading] = useState(false)
  const [loadingText, setLoadingText] = useState('')
  const [error, setError] = useState('')

  const PRESETS = [
    { name: 'Mall to City Hospital', pAddr: 'Central Mall, Bangalore', hAddr: 'City Hospital, Bangalore' },
    { name: 'Station to Apollo', pAddr: 'Bangalore City Railway Station', hAddr: 'Apollo Hospital, Bangalore' }
  ]

  const handleDispatch = async (e) => {
    setLoading(true)
    setError('')

    try {
      setLoadingText('Resolving addresses...')
      const patientGeo = await geocodeAddress(patientAddress)
      if (!patientGeo) throw new Error(`Could not find location for: ${patientAddress}`)

      const hospitalGeo = await geocodeAddress(hospitalAddress)
      if (!hospitalGeo) throw new Error(`Could not find location for: ${hospitalAddress}`)

      setLoadingText('Dispatching...')
      await api.post('/api/admin/sessions/start', {
        driverId: driver._id,
        patientName: patientGeo.name,
        patientLat: patientGeo.lat,
        patientLng: patientGeo.lng,
        hospitalName: hospitalGeo.name,
        hospitalLat: hospitalGeo.lat,
        hospitalLng: hospitalGeo.lng
      })
      alert('Emergency session dispatched!')
      onClose()
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to dispatch session.')
    } finally {
      setLoading(false)
      setLoadingText('')
    }
  }

  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <span>Dispatch: {driver.name} ({driver.driverId})</span>
          <button onClick={onClose} className={styles.closeModal}><X size={16} /></button>
        </div>
        <form onSubmit={handleDispatch} className={styles.modalForm}>
          {error && <div className={styles.formError}>{error}</div>}

          <div style={{ display: 'flex', gap: '10px', marginBottom: '15px' }}>
            {PRESETS.map(p => (
              <button
                type="button"
                key={p.name}
                onClick={() => {
                  setPatientAddress(p.pAddr);
                  setHospitalAddress(p.hAddr);
                }}
                style={{ padding: '6px 12px', background: 'var(--bg-card)', border: '1px solid var(--border-light)', color: '#fff', borderRadius: '6px', fontSize: '12px', cursor: 'pointer' }}
              >
                {p.name}
              </button>
            ))}
          </div>

          <div style={{ paddingBottom: '10px', marginBottom: '10px' }}>
            <span style={{ fontSize: '13px', color: '#8a9bb0', marginBottom: '10px', display: 'block' }}>1. PICKUP (PATIENT)</span>
            <Field label="PATIENT LOCATION / ADDRESS" required>
              <input className={styles.formInput} value={patientAddress} onChange={e => setPatientAddress(e.target.value)} placeholder="e.g. 123 Main St, Bangalore" required />
            </Field>
          </div>

          <div style={{ paddingBottom: '10px', marginBottom: '10px' }}>
            <span style={{ fontSize: '13px', color: '#8a9bb0', marginBottom: '10px', display: 'block' }}>2. DROPOFF (HOSPITAL)</span>
            <Field label="HOSPITAL NAME / ADDRESS" required>
              <input className={styles.formInput} value={hospitalAddress} onChange={e => setHospitalAddress(e.target.value)} placeholder="e.g. City Hospital, Bangalore" required />
            </Field>
          </div>

          <button type="submit" className={styles.submitBtn} disabled={loading} style={{ background: 'var(--teal-bright)' }}>
            {loading ? (loadingText || 'Dispatching...') : 'Start Emergency Session'}
          </button>
        </form>
      </div>
    </div>
  )
}

function CreateDriverModal({ onClose }) {
  const fileRef = useRef(null)
  const [form, setForm]       = useState({ name:'', email:'', phone:'', authorizedVehicleType:'ambulance', baseAddress:'' })
  const [loading, setLoading] = useState(false)
  const [loadingText, setLoadingText] = useState('')
  const [success, setSuccess] = useState(false)
  const [error, setError]     = useState('')

  const handleSubmit = async e => {
    e.preventDefault()
    setLoading(true); setError(''); setLoadingText('Resolving base address...')
    try {
      setLoadingText('Resolving base address...')
      const geo = await geocodeAddress(form.baseAddress)
      
      setLoadingText('Creating driver...')
      const driverData = {
        ...form,
        baseLat: geo?.lat || null,
        baseLng: geo?.lng || null,
        baseAddress: geo?.name || form.baseAddress
      }
      
      await api.post('/api/admin/drivers', driverData)
      setSuccess(true)
      setTimeout(onClose, 1500)
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create driver.')
    } finally { setLoading(false); setLoadingText('') }
  }

  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <span>Register New Driver</span>
          <button onClick={onClose} className={styles.closeModal}><X size={16} /></button>
        </div>

        {success ? (
          <div className={styles.successState}>
            <Check size={40} color="var(--teal-bright)" />
            <p>Driver created! Credentials sent via email.</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className={styles.modalForm}>
            {error && <div className={styles.formError}>{error}</div>}


            <div className={styles.formGrid}>
              <Field label="FULL NAME" required>
                <input className={styles.formInput} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="John Smith" required />
              </Field>
              <Field label="EMAIL ADDRESS" required>
                <input className={styles.formInput} type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="driver@example.com" required />
              </Field>
              <Field label="PHONE NUMBER">
                <input className={styles.formInput} value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} placeholder="+91 9999999999" />
              </Field>
              <Field label="VEHICLE TYPE" required>
                <select className={styles.formInput} value={form.authorizedVehicleType} onChange={e => setForm(f => ({ ...f, authorizedVehicleType: e.target.value }))}>
                  {VEHICLE_TYPES.map(t => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
                </select>
              </Field>
              <Field label="BASE LOCATION / STATION (ADDRESS)" required>
                <input className={styles.formInput} value={form.baseAddress} onChange={e => setForm(f => ({ ...f, baseAddress: e.target.value }))} placeholder="e.g. Apollo Hospital, Bangalore" required />
              </Field>
            </div>

            <div className={styles.formNote}>
              🔑 A secure password will be auto-generated and emailed to the driver.
            </div>

            <button type="submit" className={styles.submitBtn} disabled={loading}>
              {loading ? <><Loader size={14} className={styles.spin} /> {loadingText || 'Creating…'}</> : 'Create Driver & Send Credentials'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}

function Field({ label, children, required }) {
  return (
    <div className={styles.formField}>
      <label className={styles.formLabel}>{label}{required && ' *'}</label>
      {children}
    </div>
  )
}

function VehicleChip({ type }) {
  const m = { ambulance: ['var(--red-dim)', 'var(--red-bright)'], fire: ['rgba(255,107,53,0.15)', '#ff6b35'], police: ['var(--blue-dim)', 'var(--blue-bright)'] }[type] || ['var(--teal-faint)', 'var(--teal-bright)']
  return <span style={{ background: m[0], color: m[1], padding: '3px 8px', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, letterSpacing: 1, border: `1px solid ${m[1]}30` }}>{type}</span>
}
function StatusChip({ status }) {
  const active = status === 'active'
  return <span style={{ background: active ? 'var(--teal-faint)' : 'var(--red-dim)', color: active ? 'var(--teal-bright)' : 'var(--text-muted)', padding: '3px 8px', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, letterSpacing: 1 }}>{status.toUpperCase()}</span>
}
