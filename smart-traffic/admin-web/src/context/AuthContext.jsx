import { createContext, useContext, useState, useEffect } from 'react'
import api from '../api/axios'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [admin, setAdmin]       = useState(null)
  const [loading, setLoading]   = useState(true)

  useEffect(() => {
    const token = localStorage.getItem('adminToken')
    const data  = localStorage.getItem('adminData')
    if (token && data) setAdmin(JSON.parse(data))
    setLoading(false)
  }, [])

  const login = async (email, password) => {
    const res = await api.post('/api/admin/login', { email, password })
    const { accessToken, admin: adminData } = res.data.data
    localStorage.setItem('adminToken', accessToken)
    localStorage.setItem('adminData', JSON.stringify(adminData))
    setAdmin(adminData)
    return adminData
  }

  const logout = () => {
    localStorage.removeItem('adminToken')
    localStorage.removeItem('adminData')
    setAdmin(null)
  }

  return (
    <AuthContext.Provider value={{ admin, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
