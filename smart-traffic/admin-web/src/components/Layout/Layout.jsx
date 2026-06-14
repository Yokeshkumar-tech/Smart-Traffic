import { Outlet, NavLink, useNavigate } from 'react-router-dom'
import { useEffect } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useSocket } from '../../context/SocketContext'
import {
  LayoutDashboard, Map, Users, Bell, Activity,
  Radio, LogOut, WifiOff, ChevronRight, ShieldAlert
} from 'lucide-react'
import styles from './Layout.module.css'
import AlertToast from '../Alerts/AlertToast'

const NAV = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/map',       icon: Map,             label: 'Live Map'  },
  { to: '/drivers',   icon: Users,           label: 'Drivers'   },
  { to: '/sessions',  icon: Activity,        label: 'Sessions'  },
  { to: '/alerts',    icon: Bell,            label: 'Alerts',   badge: true },
  { to: '/signals',   icon: Radio,           label: 'Signals'   },
  { to: '/emergency-control', icon: ShieldAlert,     label: 'Emergency Control' },
]

export default function Layout() {
  const { admin, logout } = useAuth()
  const socketData = useSocket() || {}

  const {
    connected = false,
    unreadCount = 0,
    activeSessions = {},
    alerts = [],
    dismissAlert = () => {}
  } = socketData

  const navigate = useNavigate()

  const activeCount = Object.keys(activeSessions || {}).length
  const recentAlerts = (alerts || []).filter(a => !a.seen).slice(0, 3)

  return (
    <div className={styles.shell}>
      {/* ── Sidebar ─────────────────────────────────────────────── */}
      <aside className={styles.sidebar}>

        {/* Logo */}
        <div className={styles.logo}>
          <div className={styles.logoMark}>
            <span>🚦</span>
          </div>
          <div>
            <div className={styles.logoTitle}>TRAFFIQ</div>
            <div className={styles.logoSub}>Command Center</div>
          </div>
        </div>

        {/* Connection status */}
        <div className={styles.connStatus}>
          {connected
            ? <><div className="live-dot" /><span>LIVE</span></>
            : <><WifiOff size={10} style={{color:'var(--red-bright)'}}/><span style={{color:'var(--red-bright)'}}>OFFLINE</span></>
          }

          {activeCount > 0 && (
            <span className={styles.activeChip}>{activeCount} ACTIVE</span>
          )}
        </div>

        {/* Navigation */}
        <nav className={styles.nav}>
          {NAV.map(({ to, icon: Icon, label, badge }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `${styles.navItem} ${isActive ? styles.navActive : ''}`
              }
            >
              <Icon size={16} />
              <span>{label}</span>

              {badge && unreadCount > 0 && (
                <span className={styles.badge}>{unreadCount}</span>
              )}

              <ChevronRight size={12} className={styles.navChevron} />
            </NavLink>
          ))}
        </nav>

        {/* Admin Card */}
        <div className={styles.adminCard}>
          <div className={styles.adminAvatar}>
            {admin?.name?.[0]?.toUpperCase() || 'A'}
          </div>

          <div className={styles.adminInfo}>
            <div className={styles.adminName}>{admin?.name}</div>
            <div className={styles.adminRole}>Administrator</div>
          </div>

          <button
            className={styles.logoutBtn}
            onClick={() => {
              logout()
              navigate('/login')
            }}
          >
            <LogOut size={14} />
          </button>
        </div>

      </aside>

      {/* ── Main Content ─────────────────────────────────────────── */}
      <main className={styles.main}>

        {/* Topbar */}
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>

            <div className={styles.timeDisplay} id="clock" />

            <div className={styles.topbarDivider} />

            <span className={styles.topbarLabel}>
              {activeCount > 0
                ? <>
                    <span className="live-dot" style={{marginRight:6}} />
                    {activeCount} emergency session{activeCount > 1 ? 's' : ''} active
                  </>
                : 'No active sessions'
              }
            </span>

          </div>

          <div className={styles.topbarRight}>

            {unreadCount > 0 && (
              <div
                className={styles.alertPill}
                onClick={() => navigate('/alerts')}
              >
                <div className="live-dot red" />
                <span>
                  {unreadCount} unread alert{unreadCount > 1 ? 's' : ''}
                </span>
              </div>
            )}

          </div>
        </header>

        {/* Page Content */}
        <div className={styles.content}>
          <Outlet />
        </div>

      </main>

      {/* Alert Toast Stack */}
      <div className={styles.toastStack}>
        {recentAlerts.map(alert => (
          <AlertToast
            key={alert.id}
            alert={alert}
            onDismiss={() => dismissAlert(alert.id)}
          />
        ))}
      </div>

      <ClockUpdater />
    </div>
  )
}

function ClockUpdater() {
  useEffect(() => {
    const tick = () => {
      const el = document.getElementById('clock')
      if (el) {
        el.textContent = new Date().toLocaleTimeString('en-US', {
          hour12: false
        })
      }
    }

    tick()
    const id = setInterval(tick, 1000)

    return () => clearInterval(id)
  }, [])

  return null
}