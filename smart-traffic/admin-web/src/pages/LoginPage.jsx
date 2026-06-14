import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import styles from './LoginPage.module.css'
import { Eye, EyeOff, Loader } from 'lucide-react'

export default function LoginPage() {
  const { login }    = useAuth()
  const navigate     = useNavigate()
  const [email, setEmail]       = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw]     = useState(false)
  const [loading, setLoading]   = useState(false)
  const [error, setError]       = useState('')

  const handleSubmit = async e => {
    e.preventDefault()
    setError(''); setLoading(true)
    try {
      await login(email.trim(), password)
      navigate('/dashboard')
    } catch (err) {
      setError(err.response?.data?.message || 'Login failed. Check your credentials.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.page}>
      {/* Animated grid background */}
      <div className={styles.grid} />
      <div className={styles.scanline} />

      <div className={styles.card}>
        {/* Header */}
        <div className={styles.header}>
          <div className={styles.emblem}>🚦</div>
          <div className={styles.system}>TRAFFIQ COMMAND</div>
          <div className={styles.subtitle}>Authorized Personnel Only</div>
        </div>

        {/* Form */}
        <form className={styles.form} onSubmit={handleSubmit}>
          {error && (
            <div className={styles.errorBanner}>
              <span>⚠</span> {error}
            </div>
          )}

          <div className={styles.field}>
            <label className={styles.label}>ADMIN EMAIL</label>
            <input
              className={styles.input}
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="admin@example.com"
              autoComplete="email"
              required
            />
          </div>

          <div className={styles.field}>
            <label className={styles.label}>ACCESS CODE</label>
            <div className={styles.pwWrap}>
              <input
                className={styles.input}
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="••••••••••"
                autoComplete="current-password"
                required
              />
              <button type="button" className={styles.eyeBtn} onClick={() => setShowPw(!showPw)}>
                {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </div>

          <button className={styles.submitBtn} disabled={loading} type="submit">
            {loading
              ? <><Loader size={14} className={styles.spin} /> AUTHENTICATING</>
              : 'ACCESS COMMAND CENTER →'
            }
          </button>
        </form>

        {/* Footer */}
        <div className={styles.footer}>
          <div className={styles.footerLine}><span className={styles.dot} />END-TO-END ENCRYPTED</div>
          <div className={styles.footerLine}><span className={styles.dot} />ACTIVITY LOGGED</div>
        </div>
      </div>
    </div>
  )
}
