import React, { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';

import { AuthProvider } from './src/context/AuthContext';
import AppNavigator from './src/navigation/AppNavigator';

const LOCATION_TASK_NAME = 'background-location-task';

// Define the background task
TaskManager.defineTask(LOCATION_TASK_NAME, async ({ data, error }) => {
  if (error) {
    console.error('Background location task error:', error);
    return;
  }
  if (data) {
    const { locations } = data;
    const location = locations[0];
    if (location) {
      try {
        const token = await SecureStore.getItemAsync('accessToken');
        // If we can't get a dynamic URL, use the hardcoded fallback
        const apiBase = 'http://192.168.43.131:5000';

        if (token) {
          await axios.post(`${apiBase}/api/driver/location`, {
            lat: location.coords.latitude,
            lng: location.coords.longitude,
          }, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 5000
          });
        }
      } catch (err) {
        console.warn('Background sync failed', err.message);
      }
    }
  }
});

export default function App() {
  useEffect(() => {
    const setupBackgroundTracking = async () => {
      const { status: foreground } = await Location.requestForegroundPermissionsAsync();
      if (foreground === 'granted') {
        await Location.requestBackgroundPermissionsAsync();
        // Task is started/stopped inside AuthContext or Screens depending on login state
      }
    };
    setupBackgroundTracking();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <AppNavigator />
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
