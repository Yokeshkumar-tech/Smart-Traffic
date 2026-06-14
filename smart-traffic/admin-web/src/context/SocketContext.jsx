import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react'
import { io } from 'socket.io-client'
import { useAuth } from './AuthContext'

const SocketContext = createContext(null)

export function SocketProvider({ children }) {
  const { admin } = useAuth()
  const socketRef = useRef(null)
  const [connected, setConnected] = useState(false)
  const [activeSessions, setActiveSessions] = useState({})  // sessionId → session data
  const [idleDrivers, setIdleDrivers] = useState({})  // driverId -> driver location data
  const [alerts, setAlerts] = useState([])    // unread alert queue
  const [signalOverrides, setSignalOverrides] = useState({})
  const [crossRedSignals, setCrossRedSignals] = useState({})  // signalId → { duration, sessionId, until }
  const [conflicts, setConflicts] = useState([])  // active signal conflicts
  const [sosPanics, setSosPanics] = useState([])  // SOS panic alerts // signalId → override info

  useEffect(() => {
    if (!admin) return

    const socket = io(import.meta.env.VITE_API_URL || 'http://localhost:5000', {
      transports: ['websocket'],
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    })

    socketRef.current = socket

    socket.on('connect', () => {
      setConnected(true)
      socket.emit('admin:join', admin.id)
      console.log('🔌 Socket connected')
    })

    socket.on('disconnect', () => {
      setConnected(false)
      console.warn('🔌 Socket disconnected')
    })

    // ── Session lifecycle ──────────────────────────────────────────────────────
    socket.on('session:started', (data) => {
      setActiveSessions(prev => ({
        ...prev,
        [data.sessionId]: {
          ...data,
          lat: null, lng: null,
          etaSeconds: null,
          distanceMeters: null,
          speed: 0,
          status: 'emergency',
          // Store initial ORS polyline (may be empty [] if no GPS yet at session start)
          routePolyline: data.routePolyline || [],
        }
      }))
    })

    socket.on('gps:update', (data) => {
      setActiveSessions(prev => {
        const existing = prev[data.sessionId] || {}
        return {
          ...prev,
          [data.sessionId]: {
            ...existing,
            ...data,
            // Keep polyline — prefer latest non-empty one (route may have been
            // empty at session start if GPS wasn't ready, now filled in)
            routePolyline: (data.routePolyline?.length > 0)
              ? data.routePolyline
              : (existing.routePolyline || []),
          }
        }
      })
      // Track signal overrides
      if (data.signalsTriggered?.length > 0) {
        data.signalsTriggered.forEach(sigObj => {
          const sId = sigObj.signalId || sigObj;
          const duration = sigObj.holdDuration || 30;
          setSignalOverrides(prev => ({
            ...prev,
            [sId]: { 
              sessionId: data.sessionId, 
              triggeredAt: Date.now(), 
              until: Date.now() + duration * 1000 
            }
          }))
        })
      }
    })

    socket.on('session:stopped', (data) => {
      setActiveSessions(prev => {
        const next = { ...prev }
        if (next[data.sessionId]) {
          next[data.sessionId] = { ...next[data.sessionId], status: 'completed' }
          // Remove after 3s delay so UI can show completion state
          setTimeout(() => {
            setActiveSessions(p => {
              const n = { ...p }
              delete n[data.sessionId]
              return n
            })
          }, 3000)
        }
        return next
      })
    })

    socket.on('session:completed', (data) => {
      socket.emit('session:stopped', data) // reuse same logic
    })

    // ── Alerts ─────────────────────────────────────────────────────────────────
    socket.on('signal:conflict', (data) => {
      setConflicts(prev => [data, ...prev].slice(0, 5))
    })
    socket.on('corridor:cleared', (data) => {
      setActiveSessions(prev => {
        const existing = prev[data.sessionId] || {}
        return {
          ...prev,
          [data.sessionId]: {
            ...existing,
            corridorDepth: data.corridorDepth,
            corridorSignals: data.signalsCleared,
            routePolyline: (data.routePolyline?.length > 0)
              ? data.routePolyline
              : (existing.routePolyline || []),
          }
        }
      })
      // Also update global overrides state
      if (data.signalsCleared?.length > 0) {
        setSignalOverrides(prev => {
          const next = { ...prev }
          data.signalsCleared.forEach(sig => {
            next[sig.signalId] = {
              sessionId: data.sessionId,
              triggeredAt: Date.now(),
              until: Date.now() + (sig.holdDuration || 30) * 1000
            }
          })
          return next
        })
      }
    })

    socket.on('signal:overridden', (data) => {
      setSignalOverrides(prev => ({
        ...prev,
        [data.signalId]: {
          sessionId: data.sessionId,
          triggeredAt: Date.now(),
          until: Date.now() + (data.duration || 30) * 1000
        }
      }))
    })

    socket.on('signal:reverted', (data) => {
      setSignalOverrides(prev => {
        const next = { ...prev }
        delete next[data.signalId]
        return next
      })
    })
    socket.on('sos:panic', (data) => {
      setSosPanics(prev => [data, ...prev].slice(0, 3))
      // Play audio alert if browser allows
      try { new Audio('data:audio/wav;base64,//uQRAAAAWMSLwUIYAAsYkXgoQwAEaYLWfkWgAI0wWs/ItAAAGDgYtAgAyN+QWaAAihwMWm4G8QQRDiMcCBcH3Cc+CDv/7xA4Tvh9Rz/y8QADBwMWgQAZG/ILNAARQ4GLTcDeIIIhxGOBAuD7hOfBB3/94gcJ3w+o5/5eIAIAAAVwWgQAVQ2ORaIQwEMAJiDg95G4nQL7mQVWI6GwRcfsZAcsKkJvxgxEjzFUgfHoSQ9Qq7KNwqHwuB13MA4a1q/DmBrHgPcmjiGoh//EwC5nGPEmS4RcfkVKOhJf+WOgoxJclFz3kgn//dBA+ya1GhurNn8zb//9NNutNuhz31f////9vt///z+IdAEAAAK4LQIAKobHItEIYCGAExBwe8jcToF9zIKrEdDYIuP2MgOWFSE34wYiR5iqQPj0JIeoVdlG4VD4XA67mAcNa1fhzA1jwHuTRxDUQ//iYBczjHiTJcIuPyKlHQkv/LHQUYkuSi57yQT//uggfZNajQ3Vmz+Zt//+mm3Wm3Q576v////+32///5/EOgAAADVghQAAAAA==').play() } catch (e) { }
    })
    socket.on('alert:delay', (data) => {
      setAlerts(prev => [{ ...data, type: 'delay', seen: false, id: Date.now() }, ...prev.slice(0, 49)])
    })

    socket.on('alert:gpslost', (data) => {
      setAlerts(prev => [{ ...data, type: 'gps-lost', seen: false, id: Date.now() }, ...prev.slice(0, 49)])
    })

    socket.on('alert:idle', (data) => {
      setAlerts(prev => [{ ...data, type: 'idle', seen: false, id: Date.now() }, ...prev.slice(0, 49)])
    })

    // Cross-signal forced RED — ambulance crossing perpendicularly
    socket.on('signal:cross_red', (data) => {
      setCrossRedSignals(prev => ({
        ...prev,
        [data.signalId]: {
          sessionId: data.sessionId,
          duration: data.duration,
          until: Date.now() + data.duration * 1000,
        }
      }))
      // Auto-remove after duration
      setTimeout(() => {
        setCrossRedSignals(prev => {
          const next = { ...prev }
          delete next[data.signalId]
          return next
        })
      }, data.duration * 1000)
    })

    socket.on('driver:update', (data) => {
      setIdleDrivers(prev => ({
        ...prev,
        [data.driverId]: {
          ...data,
          updatedAt: Date.now()
        }
      }))
    })

    // Remove idle drivers if they become part of an active session
    socket.on('session:started', (data) => {
      setIdleDrivers(prev => {
        const next = { ...prev }
        delete next[data.driverId]
        return next
      })
    })

    return () => {
      socket.disconnect()
      socketRef.current = null
    }
  }, [admin])

  const dismissAlert = useCallback((id) => {
    setAlerts(prev => prev.map(a => a.id === id ? { ...a, seen: true } : a))
  }, [])

  const stopSession = useCallback((sessionId) => {
    socketRef.current?.emit('admin:stop', { sessionId })
  }, [])

  const unreadCount = alerts.filter(a => !a.seen).length

  return (
    <SocketContext.Provider value={{
      connected, activeSessions, idleDrivers, alerts, unreadCount,
      signalOverrides, crossRedSignals, conflicts, sosPanics, dismissAlert, stopSession,
      socket: socketRef.current
    }}>
      {children}
    </SocketContext.Provider>
  )
}

export const useSocket = () => useContext(SocketContext)
