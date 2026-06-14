import axios from 'axios';
import * as SecureStore from 'expo-secure-store';

// EXPO_PUBLIC_ prefix = bundled at build time (Expo SDK 49+ standard).
// Do NOT use Constants.expoConfig?.extra on physical devices — it can be
// undefined in SDK 54 Expo Go, causing silent fallback to 'localhost:5000'
// which is the phone itself (not the server), causing "Network Error".
const BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL || 'http://192.168.43.131:5000';

console.log('[API] Base URL:', BASE_URL); // Visible in Metro logs for debugging

// Create main axios instance
const api = axios.create({
  baseURL: BASE_URL,
  timeout: 15000, // 15s standard timeout
  headers: { 'Content-Type': 'application/json' },
});

// ─── Request Interceptor — attach access token ────────────────────────────────
api.interceptors.request.use(
  async (config) => {
    const token = await SecureStore.getItemAsync('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// ─── Response Interceptor — handle token refresh ──────────────────────────────
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // If 401 and we haven't tried refreshing yet
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const refreshToken = await SecureStore.getItemAsync('refreshToken');
        if (!refreshToken) throw new Error('No refresh token');

        const response = await axios.post(`${BASE_URL}/api/driver/refresh`, { refreshToken });
        const { accessToken } = response.data.data;

        await SecureStore.setItemAsync('accessToken', accessToken);
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        // Refresh failed — clear tokens, force re-login
        await SecureStore.deleteItemAsync('accessToken');
        await SecureStore.deleteItemAsync('refreshToken');
        // AuthContext will handle redirect to login
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);

export default api;
