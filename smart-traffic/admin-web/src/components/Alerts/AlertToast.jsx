import { X, AlertTriangle, WifiOff, ParkingCircle } from 'lucide-react'
import styles from './AlertToast.module.css'

const ICONS = {
  delay:     AlertTriangle,
  'gps-lost': WifiOff,
  idle:       ParkingCircle,
}
const COLORS = {
  delay:     'amber',
  'gps-lost': 'red',
  idle:       'orange',
}
const TITLES = {
  delay:     'VEHICLE DELAYED',
  'gps-lost': 'GPS SIGNAL LOST',
  idle:       'VEHICLE IDLE',
}

export default function AlertToast({ alert, onDismiss }) {
  const Icon  = ICONS[alert.type]  || AlertTriangle
  const color = COLORS[alert.type] || 'red'
  const title = TITLES[alert.type] || alert.type?.toUpperCase()

  return (
    <div className={`${styles.toast} ${styles[color]}`}>
      <div className={styles.icon}>
        <Icon size={16} />
      </div>
      <div className={styles.body}>
        <div className={styles.title}>{title}</div>
        <div className={styles.msg}>{alert.message || alert.driverName}</div>
      </div>
      <button className={styles.close} onClick={onDismiss}>
        <X size={12} />
      </button>
    </div>
  )
}
