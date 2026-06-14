import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import * as SecureStore from 'expo-secure-store';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import api from '../utils/api';

const LOCATION_TASK_NAME = 'background-location-task';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [driver, setDriver] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  const startBackgroundTracking = async () => {
    const { status: foreground } = await Location.requestForegroundPermissionsAsync();
    if (foreground !== 'granted') return;
    const { status: background } = await Location.requestBackgroundPermissionsAsync();
    if (background !== 'granted') return;

    await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 30000, // 30 seconds for idle tracking
      distanceInterval: 100, // 100 meters
      foregroundService: {
        notificationTitle: "Smart Traffic Tracking",
        notificationBody: "Monitoring your location for emergency dispatching.",
        notificationColor: "#0A1628"
      }
    });
  };

  const stopBackgroundTracking = async () => {
    const isRunning = await TaskManager.isTaskRegisteredAsync(LOCATION_TASK_NAME);
    if (isRunning) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
    }
  };

  // ── Restore session on app start ─────────────────────────────────────────────
  useEffect(() => {
    const restoreSession = async () => {
      try {
        const [token, driverData] = await Promise.all([
          SecureStore.getItemAsync('accessToken'),
          SecureStore.getItemAsync('driverData'),
        ]);

        if (token && driverData) {
          setDriver(JSON.parse(driverData));
          setIsAuthenticated(true);
          startBackgroundTracking();
        }
      } catch (error) {
        console.error('Session restore failed:', error);
      } finally {
        setIsLoading(false);
      }
    };

    restoreSession();
  }, []);

  // ── Login ────────────────────────────────────────────────────────────────────
  const login = useCallback(async (driverId, password) => {
    const response = await api.post('/api/driver/login', { driverId, password });
    const { accessToken, refreshToken, driver: driverInfo } = response.data.data;

    // Persist tokens and driver info
    await Promise.all([
      SecureStore.setItemAsync('accessToken', accessToken),
      SecureStore.setItemAsync('refreshToken', refreshToken),
      SecureStore.setItemAsync('driverData', JSON.stringify(driverInfo)),
    ]);

    setDriver(driverInfo);
    setIsAuthenticated(true);
    startBackgroundTracking();

    return driverInfo;
  }, []);

  // ── Logout ────────────────────────────────────────────────────────────────────
  const logout = useCallback(async () => {
    try {
      await Promise.all([
        SecureStore.deleteItemAsync('accessToken'),
        SecureStore.deleteItemAsync('refreshToken'),
        SecureStore.deleteItemAsync('driverData'),
      ]);
    } catch (error) {
      console.error('Logout cleanup error:', error);
    }
    setDriver(null);
    setIsAuthenticated(false);
    stopBackgroundTracking();
  }, []);

  return (
    <AuthContext.Provider value={{
      driver,
      isLoading,
      isAuthenticated,
      login,
      logout,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
