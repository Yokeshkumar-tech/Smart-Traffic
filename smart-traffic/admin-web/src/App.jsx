import { Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './context/AuthContext'
import { SocketProvider } from './context/SocketContext'
import Layout from './components/Layout/Layout'
import LoginPage from './pages/LoginPage'
import DashboardPage from './pages/DashboardPage'
import LiveMapPage from './pages/LiveMapPage'
import ReplayPage from './pages/ReplayPage'
import DriversPage from './pages/DriversPage'
import AlertsPage from './pages/AlertsPage'
import SessionsPage from './pages/SessionsPage'
import SignalsPage from './pages/SignalsPage'
import EmergencyControlPanel from './pages/EmergencyControlPanel'

function ProtectedRoute({ children }) {
  const { admin, loading } = useAuth()
  if (loading) return (
    <div style={{ height:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'#03070f' }}>
      <div style={{ fontFamily:'Space Mono', color:'#00d2be', fontSize:13, letterSpacing:2 }}>INITIALIZING...</div>
    </div>
  )
  return admin ? children : <Navigate to="/login" replace />
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={
        <ProtectedRoute>
          <SocketProvider>
            <Layout />
          </SocketProvider>
        </ProtectedRoute>
      }>
        <Route index        element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="map"       element={<LiveMapPage />} />
        <Route path="drivers"   element={<DriversPage />} />
        <Route path="alerts"    element={<AlertsPage />} />
        <Route path="sessions"  element={<SessionsPage />} />
        <Route path="signals"   element={<SignalsPage />} />
        <Route path="emergency-control" element={<EmergencyControlPanel />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
      <Route path="/sessions/:id/replay" element={<ReplayPage />} />
        </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  )
}
