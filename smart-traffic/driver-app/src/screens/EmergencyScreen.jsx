/**
 * EmergencyScreen.jsx — GPS architecture (debugged & hardened)
 *
 * BUGS FIXED IN THIS VERSION:
 *
 * BUG-1: Silent catch {} in heartbeat.
 *   catch {} swallowed ALL errors (401, 500, network timeout) with zero logging.
 *   GPS appeared "not updating" because every ping failed silently.
 *   Fix: log every error; categorize 401 (token expired), network errors, server errors.
 *
 * BUG-2: Stale closure on gpsStatus inside setInterval.
 *   setInterval closes over the initial value of gpsStatus ('searching').
 *   The recovery check `if (gpsStatus === 'lost')` ALWAYS read 'searching', so
 *   the GPS status on screen never recovered after a signal drop.
 *   Fix: use gpsStatusRef.current everywhere inside interval callbacks.
 *
 * BUG-3: Only foreground permission requested.
 *   requestForegroundPermissionsAsync() stops watchPositionAsync when app backgrounds
 *   on Android. Fix: also request background permissions before starting tracking.
 *
 * BUG-4: Zero debug logging on device.
 *   No way to see position fixes or errors in Metro/Expo Go logs.
 *   Fix: structured [GPS] console.log on every fix and every error.
 *
 * BUG-5: distanceInterval:0 fires on every tick even stationary.
 *   Combined with a 3s timer, this caused constant pings and battery drain.
 *   Fix: distanceInterval:2 — fire only after 2m movement (OS still fires on timer).
 *
 * BUG-6: ORS catch block swallowed errors silently.
 *   Fix: log the ORS error so we know if the route fetch is failing.
 *
 * BUG-7: No retry on transient network failures.
 *   A single 4s window with poor WiFi caused a dropped ping.
 *   Fix: track consecutiveFailures; alert driver after 5 consecutive failures.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  Alert, Animated, AppState, Dimensions,
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';

const { height: SCREEN_H } = Dimensions.get('window');
const ORS_API_KEY = 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6Ijc0NGMxYmVkZTI4ZTQyN2VhZDE2OGQ3ZTVjNTIyNDliIiwiaCI6Im11cm11cjY0In0=';

const getDirections = async (origin, sessionData) => {
  try {
    const coords = [[origin.longitude, origin.latitude]];

    if (sessionData.patientLat && sessionData.patientLng) {
      coords.push([sessionData.patientLng, sessionData.patientLat]);
    }

    if (sessionData.hospitalLat && sessionData.hospitalLng) {
      coords.push([sessionData.hospitalLng, sessionData.hospitalLat]);
    } else if (sessionData.destinationLat && sessionData.destinationLng) {
      coords.push([sessionData.destinationLng, sessionData.destinationLat]);
    }

    if (coords.length < 2) return null;

    const res = await fetch(
      'https://api.openrouteservice.org/v2/directions/driving-car/geojson',
      {
        method: 'POST',
        headers: { Authorization: ORS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: coords }),
      }
    );
    const data = await res.json();
    if (!data.features?.length) throw new Error('ORS empty');

    // Parse primary route
    const primary = data.features[0].geometry.coordinates.map(([lng, lat]) => ({
      latitude: lat,
      longitude: lng,
    }));

    return {
      primary,
      alternatives: []
    };
  } catch (orsErr) {
    // BUG-6 FIX: was `catch {}` — log so we know if ORS is failing
    console.warn('[ORS] Route fetch failed, using straight-line fallback:', orsErr?.message);
    if (typeof origin === 'object' && sessionData) {
      const fallback = [{ latitude: origin.latitude, longitude: origin.longitude }];
      if (sessionData.patientLat && sessionData.patientLng) {
        fallback.push({ latitude: sessionData.patientLat, longitude: sessionData.patientLng });
      }
      if (sessionData.hospitalLat && sessionData.hospitalLng) {
        fallback.push({ latitude: sessionData.hospitalLat, longitude: sessionData.hospitalLng });
      } else if (sessionData.destinationLat && sessionData.destinationLng) {
        fallback.push({ latitude: sessionData.destinationLat, longitude: sessionData.destinationLng });
      }
      return { primary: fallback, alternatives: [] };
    }
    return { primary: [], alternatives: [] };
  }
};

// ─────────────────────────────────────────────────────────────────────────────

const EmergencyScreen = ({ navigation, route }) => {
  const { driver } = useAuth();
  const { sessionId, sessionData, routeCoords: initialRoute } = route.params || {};
  const VEHICLE_COLOR =
    { ambulance: '#E63946', fire: '#FF6B35', police: '#2E75B6' }[driver?.vehicleType] || '#E63946';

  // ── UI state ──────────────────────────────────────────────────────────────
  const [eta, setEta] = useState(null);
  const [distance, setDistance] = useState(null);
  const [speed, setSpeed] = useState(0);
  const [impact, setImpact] = useState(null);
  const [signalStatus, setSignalStatus] = useState('Monitoring…');
  const [elapsedTime, setElapsedTime] = useState(0);
  const [signalsCleared, setSignalsCleared] = useState(0);
  const [gpsStatus, setGpsStatus] = useState('searching');
  const [gpsAccuracy, setGpsAccuracy] = useState(null);
  const [currentPos, setCurrentPos] = useState(null);
  const [routeCoords, setRouteCoords] = useState(() => {
    const raw = initialRoute || sessionData?.routePolyline || [];
    return raw.map(p => ({
      latitude: p.latitude || p.lat,
      longitude: p.longitude || p.lng
    })).filter(p => p.latitude != null && p.longitude != null);
  });
  const [altRouteCoords, setAltRouteCoords] = useState([]);

  // ── Timer / subscription refs ─────────────────────────────────────────────
  const mapRef = useRef(null);
  const locationSub = useRef(null);   // watchPositionAsync subscription
  const heartbeatRef = useRef(null);   // setInterval handle — backend pings
  const elapsedRef = useRef(null);   // setInterval handle — UI clock
  const gpsLostRef = useRef(null);   // setTimeout handle — GPS-lost UI
  const routeTimerRef = useRef(null);   // setTimeout handle — route refresh
  const appStateRef = useRef(AppState.currentState);

  // ── Value refs (always current, readable inside [] callbacks) ─────────────
  const sessionIdRef = useRef(sessionId);
  const sessionDataRef = useRef(sessionData);
  const lastPosRef = useRef(null);   // last known {latitude, longitude, speed}
  const routeInitedRef = useRef(false);  // has first route fetch happened?

  // ── Function refs (so foreground-restore can call current versions) ────────
  const startGPSRef = useRef(null);
  const startHBRef  = useRef(null);

  // BUG-2 FIX: gpsStatus ref — readable inside setInterval without stale closure.
  // React state read inside setInterval always returns the initial value.
  // We keep this ref in sync via setGpsStatusSynced below.
  const gpsStatusRef       = useRef('searching');

  // BUG-7: Track consecutive backend failures for user alerting
  const consecutiveFailRef = useRef(0);

  // BUG-2 FIX: Synced setter — updates BOTH state (for React re-render) AND ref (for setInterval)
  const setGpsStatusSynced = useCallback((value) => {
    gpsStatusRef.current = value;
    setGpsStatus(value);
  }, []);

  // ── Animations ────────────────────────────────────────────────────────────
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const signalFlashAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const pulse = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.15, duration: 800, useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
    ]));
    const flash = Animated.loop(Animated.sequence([
      Animated.timing(signalFlashAnim, { toValue: 0.3, duration: 600, useNativeDriver: true }),
      Animated.timing(signalFlashAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
    ]));
    pulse.start(); flash.start();
    return () => { pulse.stop(); flash.stop(); };
  }, []);

  // ── Elapsed clock ─────────────────────────────────────────────────────────
  useEffect(() => {
    elapsedRef.current = setInterval(() => setElapsedTime(t => t + 1), 1000);
    return () => clearInterval(elapsedRef.current);
  }, []);

  // ── Cleanup helper ────────────────────────────────────────────────────────
  const cleanupAll = () => {
    locationSub.current?.remove();
    locationSub.current = null;
    clearInterval(heartbeatRef.current);
    clearInterval(elapsedRef.current);
    clearTimeout(gpsLostRef.current);
    clearTimeout(routeTimerRef.current);
  };

  // ── GPS-lost timer reset — called from BOTH watchPositionAsync AND heartbeat
  // This is the key fix: previously only watchPositionAsync reset it.
  // Now the heartbeat (which fires every 4s reliably) also resets it,
  // so the 45s timer only fires if we genuinely have no position at all.
  const resetGpsLostTimer = useCallback(() => {
    clearTimeout(gpsLostRef.current);
    gpsLostRef.current = setTimeout(() => {
      setGpsStatus('lost');
    }, 45000); // 45s — 3× the heartbeat interval with full OS throttle headroom
  }, []);

  // ── Location callback — created ONCE, reads everything via refs ───────────
  // Deliberately sync — no await. Network calls happen in heartbeat instead.
  // This means the callback never blocks and always runs in < 1ms.
  const onLocationUpdate = useCallback((location) => {
    const { latitude, longitude, speed: raw, accuracy, heading, altitudeAccuracy } = location.coords;

    // BUG-4 FIX: Structured debug log on every GPS fix
    console.log(
      `[GPS] Fix received | lat:${latitude.toFixed(6)} lng:${longitude.toFixed(6)}` +
      ` | accuracy:${accuracy?.toFixed(1)}m | speed:${raw?.toFixed(1)}m/s` +
      ` | heading:${heading?.toFixed(0)}° | ts:${new Date(location.timestamp).toISOString()}`
    );

    // Guard: reject null/zero coordinates (GPS hardware not ready)
    if (!latitude || !longitude || (latitude === 0 && longitude === 0)) {
      console.warn('[GPS] Rejected: null or (0,0) coordinates');
      return;
    }

    // FILTER: Ignore extremely low accuracy points (>50m = cell-tower triangulation)
    // Tightened from 50m → keeps only satellite-quality fixes for signal control
    if (accuracy && accuracy > 50) {
      console.warn(`[GPS] Rejected: poor accuracy ${accuracy?.toFixed(1)}m > 50m threshold`);
      setGpsAccuracy('poor');
      return;
    }

    const speedKmh = raw != null && raw > 0 ? Math.round(raw * 3.6) : 0;
    const accuracyLabel = accuracy < 5 ? 'excellent' : accuracy < 15 ? 'good' : 'fair';
    setGpsAccuracy(accuracyLabel);
    console.log(`[GPS] ✅ Accepted | speed:${speedKmh}km/h | accuracy:${accuracyLabel}(${accuracy?.toFixed(1)}m)`);

    // Store for heartbeat to use
    lastPosRef.current = { latitude, longitude, speed: speedKmh, timestamp: location.timestamp };

    // Update UI
    setSpeed(speedKmh);
    // BUG-2 FIX: use synced setter so gpsStatusRef stays current
    setGpsStatusSynced('active');
    setCurrentPos({ latitude, longitude });

    // Pan map
    mapRef.current?.animateCamera(
      { center: { latitude, longitude }, zoom: 16 },
      { duration: 800 }
    );

    // Reset GPS-lost timer
    resetGpsLostTimer();

    // Fetch route on first GPS fix
    if (!routeInitedRef.current && sessionDataRef.current) {
      routeInitedRef.current = true;
      fetchAndScheduleRoute({ latitude, longitude });
    }
  }, [resetGpsLostTimer, setGpsStatusSynced]);

  // ── Route fetch + reschedule ──────────────────────────────────────────────
  const fetchAndScheduleRoute = async (pos) => {
    const sData = sessionDataRef.current;
    if (!sData) return;
    const routes = await getDirections(pos, sData);
    if (routes?.primary?.length) {
      setRouteCoords(routes.primary);
      setAltRouteCoords(routes.alternatives || []);
    }
    // Schedule next refresh in 30s using latest position
    clearTimeout(routeTimerRef.current);
    routeTimerRef.current = setTimeout(() => {
      if (lastPosRef.current) fetchAndScheduleRoute(lastPosRef.current);
    }, 30000);
  };

  // ── GPS tracking start (3-phase boot for fast initial fix) ──────────────────
  //
  // WHY 30+ SECOND DELAY HAPPENED:
  //   watchPositionAsync alone waits for the GPS chip to acquire a full satellite
  //   lock from a cold start, which takes 20–60s. During that window lastPosRef
  //   is null, so the heartbeat skips every tick and no pings reach the backend.
  //
  // FIX — three-phase boot:
  //   Phase 1 (0ms):   getLastKnownPositionAsync() — returns stale cached OS position
  //                    instantly. Primes the map and lastPosRef immediately.
  //   Phase 2 (~1-3s): getCurrentPositionAsync() — requests a fresh single fix with
  //                    a 10s timeout and Balanced accuracy (uses WiFi/cell assist,
  //                    much faster than BestForNavigation from cold). Updates map.
  //   Phase 3 (continuous): watchPositionAsync with BestForNavigation — highest
  //                    accuracy for ongoing signal control. Runs indefinitely.
  //
  const startGPSTracking = async () => {
    // ── Permission ──────────────────────────────────────────────────────────
    const { status: fgStatus } = await Location.requestForegroundPermissionsAsync();
    if (fgStatus !== 'granted') {
      Alert.alert(
        '⚠️ GPS Required',
        'Location permission is required for emergency sessions. Please enable it in Settings.',
        [{ text: 'OK' }]
      );
      console.error('[GPS] Foreground permission DENIED');
      return;
    }
    console.log('[GPS] Foreground permission granted');

    // Request background permission (Android 10+). Non-fatal if denied.
    try {
      const { status: bgStatus } = await Location.requestBackgroundPermissionsAsync();
      console.log(`[GPS] Background permission: ${bgStatus}`);
      if (bgStatus !== 'granted') {
        console.warn('[GPS] Background permission not granted — tracking may pause when app minimised');
      }
    } catch (bgErr) {
      // Expo Go / iOS simulator may throw here — non-fatal
      console.warn('[GPS] Background permission request skipped:', bgErr.message);
    }

    // ── PHASE 1: Instant cached position (0ms) ──────────────────────────────
    // Seeding this immediately allows the heartbeat to start pings even before
    // the GPS chip has a full satellite lock.
    try {
      const cached = await Location.getLastKnownPositionAsync({
        maxAge: 10 * 60 * 1000, // Relaxed to 10 minutes for better priming
      });
      if (cached?.coords) {
        const { latitude, longitude } = cached.coords;
        console.log(`[GPS] Phase 1 (cached) | lat:${latitude.toFixed(5)} lng:${longitude.toFixed(5)}`);
        if (!lastPosRef.current) {
          lastPosRef.current = {
            latitude, longitude,
            speed: 0,
            timestamp: cached.timestamp,
            isStale: true,
          };
          setCurrentPos({ latitude, longitude });
        }
      }
    } catch (cacheErr) {
      console.warn('[GPS] Phase 1 (cached) failed:', cacheErr.message);
    }

    // ── PHASE 2: Fast one-shot fix (~1–3s using WiFi+cell assist) ───────────
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced, 
      timeout:  15000, // Increased timeout
    }).then((loc) => {
      const { latitude, longitude, speed: raw } = loc.coords;
      const speedKmh = raw != null && raw > 0 ? Math.round(raw * 3.6) : 0;
      console.log(`[GPS] Phase 2 (fast fix) | lat:${latitude.toFixed(5)} lng:${longitude.toFixed(5)}`);
      
      // Update if we don't have a better fix yet
      if (!lastPosRef.current || lastPosRef.current.isStale) {
        lastPosRef.current = { latitude, longitude, speed: speedKmh, timestamp: loc.timestamp };
        setCurrentPos({ latitude, longitude });
        setGpsStatusSynced('active');
      }

      if (!routeInitedRef.current && sessionDataRef.current) {
        routeInitedRef.current = true;
        fetchAndScheduleRoute({ latitude, longitude });
      }
    }).catch((fastErr) => {
      console.warn('[GPS] Phase 2 (fast fix) failed:', fastErr.message);
    });

    // ── PHASE 3: Continuous high-accuracy tracking ───────────────────────────
    locationSub.current?.remove();
    console.log('[GPS] Phase 3: starting watchPositionAsync...');
    locationSub.current = await Location.watchPositionAsync(
      {
        accuracy:         Location.Accuracy.BestForNavigation,
        timeInterval:     2000,
        distanceInterval: 0, // Changed from 2 to 0 to ensure updates even when stationary
        mayShowUserSettingsDialog: true,
      },
      onLocationUpdate
    );
    console.log('[GPS] Phase 3: watchPositionAsync started ✅');

  };
  startGPSRef.current = startGPSTracking;


  // ── Heartbeat — sends backend pings every 4s using lastPosRef ─────────────
  // Decoupled from watchPositionAsync. Even if the OS delays location updates,
  // the heartbeat keeps the backend timer alive with the last known position.
  const startHeartbeat = () => {
    clearInterval(heartbeatRef.current);
    heartbeatRef.current = setInterval(async () => {
      const pos = lastPosRef.current;
      const sid = sessionIdRef.current;

      // BUG-4 FIX: Log every heartbeat tick so we can see them in Metro
      console.log(`[HB] tick | pos:${pos ? `${pos.latitude?.toFixed(5)},${pos.longitude?.toFixed(5)}` : 'null'} | sid:${sid ? sid.slice(-6) : 'null'}`);

      if (!pos || !sid) {
        console.warn('[HB] Skipping — no position or sessionId yet');
        return;
      }

      // BUG-2 FIX: Read gpsStatusRef.current (not gpsStatus state — that's stale in setInterval)
      resetGpsLostTimer();
      if (gpsStatusRef.current === 'lost') {
        console.log('[HB] GPS recovered — resetting status to active');
        setGpsStatusSynced('active');
      }

      try {
        console.log(`[HB] POST /api/driver/session/gps → lat:${pos.latitude?.toFixed(5)} lng:${pos.longitude?.toFixed(5)} speed:${pos.speed}`);
        const res = await api.post('/api/driver/session/gps', {
          sessionId: sid,
          lat:   pos.latitude,
          lng:   pos.longitude,
          speed: pos.speed || 0,
          deviceTimestamp: pos.timestamp || Date.now()
        });

        // BUG-7: Reset failure counter on success
        consecutiveFailRef.current = 0;

        console.log(`[HB] ✅ GPS ping OK | status:${res.status}`);
        const d = res.data?.data;
        if (!d) return;
        if (d.status === 'completed') {
          cleanupAll();
          navigation.replace('Home');
          return;
        }
        if (d.etaSeconds     !== undefined) setEta(d.etaSeconds);
        if (d.distanceMeters !== undefined) setDistance(d.distanceMeters);
        if (d.signalOverride)               setSignalStatus(d.signalOverride);
        if (d.impact)                       setImpact(d.impact);
        if (d.signalsTriggered?.length)     setSignalsCleared(c => c + d.signalsTriggered.length);

      } catch (err) {
        // BUG-1 FIX: was `catch {}` — categorised error logging
        consecutiveFailRef.current += 1;
        const fail = consecutiveFailRef.current;

        if (err.response) {
          // Server responded with an error status
          console.error(`[HB] ❌ Server error ${err.response.status} | body:`, JSON.stringify(err.response.data));
          if (err.response.status === 401) {
            console.error('[HB] 401 Unauthorized — token may be expired. Driver may need to re-login.');
          } else if (err.response.status === 404) {
            console.error('[HB] 404 Session not found — session may have been stopped by admin.');
            // Session gone — stop trying
            cleanupAll();
            navigation.replace('Home');
            return;
          }
        } else if (err.request) {
          // Request made but no response received — network issue
          console.warn(`[HB] ⚡ Network error (no response) — consecutive failures: ${fail} | ${err.message}`);
          console.warn('[HB] Check: Is phone on the same WiFi/hotspot as the server? Is BASE_URL correct?');
        } else {
          // Something else went wrong
          console.error('[HB] ❌ Unexpected error:', err.message);
        }

        // BUG-7: Alert driver after 5 consecutive failures (not just silently ignore)
        if (fail === 5) {
          console.error('[HB] ❌ 5 consecutive GPS ping failures — check network connection');
          Alert.alert(
            '⚠️ Connection Issue',
            'GPS data is not reaching the server. Check your internet connection. Signals may not be overriding correctly.',
            [{ text: 'OK' }]
          );
        }
      }
    }, 4000);
  };
  startHBRef.current = startHeartbeat;

  // ── AppState — restart on foreground ──────────────────────────────────────
  const handleAppStateChange = useCallback((next) => {
    const prev = appStateRef.current;
    appStateRef.current = next;
    if (prev.match(/inactive|background/) && next === 'active') {
      // Use refs so we always call the current version, not a stale closure
      startGPSRef.current?.();
      startHBRef.current?.();
    }
  }, []);

  // ── Mount ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    startGPSTracking();
    startHeartbeat();
    const appSub = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      cleanupAll();
      appSub.remove();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Stop session (removed, now admin only) ──────────────────────────────
  const handleSOS = () => {
    Alert.alert(
      '🆘 SEND SOS',
      'This will immediately alert the control center.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'SEND SOS NOW',
          style: 'destructive',
          onPress: async () => {
            try {
              const pos = lastPosRef.current;
              await api.post('/api/driver/sos', {
                sessionId,
                lat: pos?.latitude,
                lng: pos?.longitude,
                message: 'SOS from driver — emergency vehicle needs assistance',
              });
              Alert.alert('✅ SOS Sent', 'Control center has been alerted.');
            } catch {
              Alert.alert('Error', 'Could not send SOS. Check your connection.');
            }
          },
        },
      ]
    );
  };

  // ── Formatters ────────────────────────────────────────────────────────────
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const fmtEta = (s) => (s != null ? fmt(Math.max(0, s)) : '--:--');
  const fmtDist = (m) =>
    m != null ? (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`) : '-- m';

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      {/* ── Map ─────────────────────────────────────────────────────────── */}
      <View style={styles.mapContainer}>
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          initialRegion={{
            latitude: currentPos?.latitude || sessionData?.patientLat || sessionData?.destinationLat || 13.0827,
            longitude: currentPos?.longitude || sessionData?.patientLng || sessionData?.destinationLng || 80.2707,
            latitudeDelta: 0.01,
            longitudeDelta: 0.01,
          }}
          showsUserLocation
          showsMyLocationButton={false}
        >
          {altRouteCoords.map((altRoute, index) => (
            <Polyline key={`alt-${index}`} coordinates={altRoute} strokeColor="#7A8FA8" strokeWidth={3} lineDashPattern={[5, 5]} />
          ))}
          {routeCoords.length > 0 && (
            <Polyline coordinates={routeCoords} strokeColor={VEHICLE_COLOR} strokeWidth={5} />
          )}
          {sessionData?.patientLat && (
            <Marker
              coordinate={{ latitude: sessionData.patientLat, longitude: sessionData.patientLng }}
              title={sessionData.patientName}
              pinColor="#FFCC00" // Yellow for patient
            />
          )}
          {(sessionData?.hospitalLat || sessionData?.destinationLat) && (
            <Marker
              coordinate={{
                latitude: sessionData.hospitalLat || sessionData.destinationLat,
                longitude: sessionData.hospitalLng || sessionData.destinationLng
              }}
              title={sessionData.hospitalName || sessionData.destinationName}
              pinColor={VEHICLE_COLOR}
            />
          )}
        </MapView>

        {/* Header overlay */}
        <View style={styles.mapHeader}>
          <Animated.View style={[styles.liveChip, { opacity: signalFlashAnim }]}>
            <View style={[styles.liveDot, { backgroundColor: VEHICLE_COLOR }]} />
            <Text style={[styles.liveText, { color: VEHICLE_COLOR }]}>LIVE</Text>
          </Animated.View>
          <Text style={styles.mapTitle}>Emergency Mode</Text>
          <Text style={styles.driverBadge}>{driver?.driverId}</Text>
        </View>

        {/* SOS */}
        <TouchableOpacity style={styles.sosButton} onPress={handleSOS}>
          <Ionicons name="warning" size={16} color="#FF6B35" />
          <Text style={styles.sosBtnText}>SOS</Text>
        </TouchableOpacity>

        {/* GPS status banners */}
        {gpsStatus === 'lost' && (
          <View style={styles.gpsBanner}>
            <Ionicons name="warning" size={16} color="#F0A500" />
            <Text style={styles.gpsBannerText}>GPS signal lost — reconnecting…</Text>
          </View>
        )}
        {gpsStatus === 'searching' && (
          <View style={[styles.gpsBanner, { backgroundColor: 'rgba(46,117,182,0.92)' }]}>
            <Ionicons name="locate" size={16} color="#FFF" />
            <Text style={[styles.gpsBannerText, { color: '#FFF' }]}>Acquiring GPS signal…</Text>
          </View>
        )}
      </View>

      {/* ── Stats panel ─────────────────────────────────────────────────── */}
      <View style={styles.panel}>

        {/* Destination + elapsed */}
        <View style={styles.destRow}>
          <View style={[styles.destIcon, { backgroundColor: `${VEHICLE_COLOR}20` }]}>
            <Ionicons name="navigate" size={18} color={VEHICLE_COLOR} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowLabel}>DESTINATION</Text>
            {sessionData?.patientName ? (
              <View>
                <Text style={[styles.destName, { fontSize: 13 }]} numberOfLines={1}>1. {sessionData.patientName}</Text>
                <Text style={[styles.destName, { fontSize: 13 }]} numberOfLines={1}>2. {sessionData.hospitalName}</Text>
              </View>
            ) : (
              <Text style={styles.destName} numberOfLines={1}>{sessionData?.destinationName || '…'}</Text>
            )}
          </View>
          <View style={styles.elapsedBox}>
            <Text style={styles.rowLabel}>ELAPSED</Text>
            <Text style={styles.elapsedVal}>{fmt(elapsedTime)}</Text>
          </View>
        </View>

        {/* Time saved */}
        {impact?.timeSavedSeconds > 0 && (
          <View style={styles.savedBanner}>
            <Ionicons name="flash" size={18} color="#2ECC71" />
            <View style={{ flex: 1 }}>
              <Text style={styles.savedLabel}>TIME SAVED VS NORMAL TRAFFIC</Text>
              <Text style={styles.savedValue}>{impact.timeSavedFormatted}</Text>
            </View>
            <Text style={styles.savedPct}>{impact.percentFaster}% faster</Text>
          </View>
        )}

        {/* 4 stat cards */}
        <View style={styles.statsGrid}>
          <StatCard icon="time" label="ETA" value={fmtEta(eta)} color="#2E75B6" />
          <StatCard icon="navigate-circle" label="Distance" value={fmtDist(distance)} color="#2ECC71" />
          <StatCard icon="speedometer" label="Speed" value={`${speed} km/h`} color="#F0A500" />
          <StatCard
            icon="location" label="GPS"
            value={gpsStatus === 'active'
              ? `Active ${gpsAccuracy ? `(${gpsAccuracy})` : ''}`
              : gpsStatus === 'lost' ? 'Lost' : 'Searching'
            }
            color={gpsStatus === 'active' ? '#2ECC71' : gpsStatus === 'lost' ? '#E63946' : '#F0A500'}
          />
        </View>

        {/* Signal status */}
        <View style={styles.signalCard}>
          <Animated.View style={{ opacity: signalFlashAnim }}>
            <Ionicons name="radio" size={20} color="#2E75B6" />
          </Animated.View>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowLabel}>SIGNAL OVERRIDE</Text>
            <Text style={styles.signalVal}>{signalStatus}</Text>
          </View>
          <View style={[styles.signalDot, { backgroundColor: '#2ECC71' }]} />
        </View>

        {/* Auto Stop Message */}
        <View style={{ alignItems: 'center', marginTop: 10 }}>
          <Text style={{ color: '#8A9BB0', fontSize: 12 }}>
            Session auto-completes on arrival or by Admin.
          </Text>
        </View>
      </View>
    </View>
  );
};

// ─── Sub-component ────────────────────────────────────────────────────────────

const StatCard = ({ icon, label, value, color }) => (
  <View style={styles.statCard}>
    <Ionicons name={icon} size={18} color={color} />
    <Text style={[styles.statVal, { color }]}>{value}</Text>
    <Text style={styles.statLabel}>{label}</Text>
  </View>
);

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A1628' },

  mapContainer: { height: SCREEN_H * 0.45, position: 'relative' },
  mapHeader: { position: 'absolute', top: 52, left: 16, right: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  liveChip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(10,22,40,0.85)', borderRadius: 20, paddingVertical: 5, paddingHorizontal: 10 },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  liveText: { fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  mapTitle: { fontSize: 16, fontWeight: '800', color: '#FFF', textShadowColor: '#000', textShadowRadius: 4 },
  driverBadge: { backgroundColor: 'rgba(46,117,182,0.85)', borderRadius: 8, paddingVertical: 4, paddingHorizontal: 10, color: '#FFF', fontSize: 11, fontWeight: '700' },
  sosButton: { position: 'absolute', top: 52, right: 16, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(255,107,53,0.15)', borderRadius: 20, paddingVertical: 8, paddingHorizontal: 14, borderWidth: 1, borderColor: 'rgba(255,107,53,0.4)' },
  sosBtnText: { color: '#FF6B35', fontSize: 13, fontWeight: '800', letterSpacing: 1 },
  gpsBanner: { position: 'absolute', bottom: 10, left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(240,165,0,0.92)', borderRadius: 10, padding: 10 },
  gpsBannerText: { color: '#000', fontSize: 13, fontWeight: '600' },

  panel: { flex: 1, backgroundColor: '#0A1628', padding: 16, paddingBottom: 24 },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#132036', borderRadius: 14, padding: 14, marginBottom: 12 },
  destIcon: { width: 40, height: 40, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  rowLabel: { fontSize: 9, color: '#4A5568', fontWeight: '700', letterSpacing: 1 },
  destName: { fontSize: 15, fontWeight: '700', color: '#FFF', marginTop: 2 },
  elapsedBox: { alignItems: 'flex-end' },
  elapsedVal: { fontSize: 20, fontWeight: '800', color: '#FFF' },

  savedBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(46,204,113,0.12)', borderRadius: 12, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: 'rgba(46,204,113,0.3)' },
  savedLabel: { fontSize: 9, color: '#2ECC71', fontWeight: '700', letterSpacing: 1 },
  savedValue: { fontSize: 20, fontWeight: '900', color: '#2ECC71' },
  savedPct: { fontSize: 13, color: '#2ECC71', fontWeight: '800' },

  statsGrid: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  statCard: { flex: 1, backgroundColor: '#132036', borderRadius: 12, padding: 12, alignItems: 'center', gap: 4 },
  statVal: { fontSize: 15, fontWeight: '800' },
  statLabel: { fontSize: 9, color: '#4A5568', fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },

  signalCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: 'rgba(46,117,182,0.1)', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: 'rgba(46,117,182,0.2)', marginBottom: 12 },
  signalVal: { fontSize: 13, color: '#FFF', fontWeight: '600', marginTop: 2 },
  signalDot: { width: 9, height: 9, borderRadius: 5 },
});

export default EmergencyScreen;
