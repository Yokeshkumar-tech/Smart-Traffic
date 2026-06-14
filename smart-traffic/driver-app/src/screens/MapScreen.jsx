/**
 * MapScreen.jsx
 *
 * Maps:    OpenStreetMap tiles via react-native-maps (no key)
 * Search:  ORS Geocode API  — real places autocomplete (same ORS key)
 * Route:   ORS Directions API — real road route with distance + duration
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert, TextInput,
  FlatList, Keyboard, ScrollView,
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';

// ─── ORS API key (used for both search AND routing) ───────────────────────────
const ORS_API_KEY = 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6Ijc0NGMxYmVkZTI4ZTQyN2VhZDE2OGQ3ZTVjNTIyNDliIiwiaCI6Im11cm11cjY0In0='; // ← paste your key here

// ─── ORS Geocode — place search + autocomplete ────────────────────────────────
// Uses ORS Pelias geocoder — same engine as Geocode.earth, built on OSM data
const searchPlaces = async (query, location) => {
  if (!query || query.length < 2) return [];
  try {
    const focusParam = location
      ? `&focus.point.lat=${location.latitude}&focus.point.lon=${location.longitude}`
      : '';
    const url =
      `https://api.openrouteservice.org/geocode/autocomplete` +
      `?api_key=${ORS_API_KEY}` +
      `&text=${encodeURIComponent(query)}` +
      `&boundary.country=IN` +        // restrict to India — change as needed
      `&size=7` +
      focusParam;
    const res  = await fetch(url);
    const data = await res.json();
    return data.features || [];
  } catch (e) {
    console.error('ORS geocode error:', e);
    return [];
  }
};

// ─── ORS Reverse Geocode — tap on map → get place name ───────────────────────
const reverseGeocode = async (lat, lng) => {
  try {
    const url =
      `https://api.openrouteservice.org/geocode/reverse` +
      `?api_key=${ORS_API_KEY}` +
      `&point.lat=${lat}&point.lon=${lng}` +
      `&size=1`;
    const res  = await fetch(url);
    const data = await res.json();
    const feature = data.features?.[0];
    if (!feature) return 'Custom Location';
    const p = feature.properties;
    return [p.name, p.locality, p.region].filter(Boolean).join(', ');
  } catch (e) {
    return 'Custom Location';
  }
};

// ─── ORS Directions — real road route ────────────────────────────────────────

const getRoute = async (origin, destination) => {
  try {
    const res = await fetch('https://api.openrouteservice.org/v2/directions/driving-car/geojson', {
      method: 'POST',
      headers: {
        'Authorization': ORS_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        coordinates: [
          [origin.longitude, origin.latitude],
          [destination.lng, destination.lat],
        ],
      }),
    });
    const data = await res.json();

    if (!data.features?.length) return null;

    const feature  = data.features[0];
    const summary  = feature.properties.summary;
    // GeoJSON coords: [lng, lat] — flip to {latitude, longitude}
    const coords   = feature.geometry.coordinates.map(([lng, lat]) => ({ latitude: lat, longitude: lng }));

    return {
      polyline:  coords,
      distance:  formatDistance(summary.distance),
      duration:  formatDuration(summary.duration),
      distanceM: Math.round(summary.distance),
      durationS: Math.round(summary.duration),
    };
  } catch (e) {
    console.error('ORS routing error:', e);
    return null;
  }
};

const formatDistance = (meters) =>
  meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;

const formatDuration = (seconds) => {
  const m = Math.floor(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

// Map ORS "layer" (place type) to an Ionicon name
const layerToIcon = (layer) => {
  switch (layer) {
    case 'venue':        return 'business-outline';
    case 'address':      return 'home-outline';
    case 'street':       return 'map-outline';
    case 'locality':
    case 'localadmin':   return 'location-outline';
    case 'county':
    case 'region':       return 'globe-outline';
    default:             return 'location-outline';
  }
};

// ─── Component ────────────────────────────────────────────────────────────────
const MapScreen = ({ navigation }) => {
  const { driver } = useAuth();
  const mapRef = useRef(null);

  const [currentLocation, setCurrentLocation]         = useState(null);
  const [selectedDestination, setSelectedDestination] = useState(null);
  const [routeCoords, setRouteCoords]                 = useState([]);
  const [routeInfo, setRouteInfo]                     = useState(null);
  const [isLoadingLocation, setIsLoadingLocation]     = useState(true);
  const [isLoadingRoute, setIsLoadingRoute]           = useState(false);
  const [isStarting, setIsStarting]                   = useState(false);
  const [searchQuery, setSearchQuery]                 = useState('');
  const [searchResults, setSearchResults]             = useState([]);
  const [isSearching, setIsSearching]                 = useState(false);
  const [showSearch, setShowSearch]                   = useState(false);

  const searchTimeout = useRef(null);

  useEffect(() => { initLocation(); }, []);

  const initLocation = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Location Required', 'GPS access is required for emergency sessions.');
      setIsLoadingLocation(false);
      return;
    }
    const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    setCurrentLocation({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
    setIsLoadingLocation(false);
  };

  // ── ORS Geocode search with 350ms debounce ───────────────────────────────
  const handleSearchChange = useCallback((text) => {
    setSearchQuery(text);
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    if (!text || text.length < 2) { setSearchResults([]); return; }

    setIsSearching(true);
    searchTimeout.current = setTimeout(async () => {
      const results = await searchPlaces(text, currentLocation);
      setSearchResults(results);
      setIsSearching(false);
    }, 350);
  }, [currentLocation]);

  // ── Select an ORS Geocode result ──────────────────────────────────────────
  // ORS returns GeoJSON Features: feature.geometry.coordinates = [lng, lat]
  //                               feature.properties = { name, locality, region, layer }
  const handleSelectPlace = async (feature) => {
    Keyboard.dismiss();
    setSearchResults([]);
    const p    = feature.properties;
    const name = p.name || p.locality || 'Unknown';
    const addr = [p.name, p.locality, p.county, p.region].filter(Boolean).join(', ');
    const [lng, lat] = feature.geometry.coordinates;

    setSearchQuery(name);
    setIsLoadingRoute(true);

    const dest = {
      id:      feature.properties.id || `ors_${Date.now()}`,
      name,
      address: addr,
      lat:     lat,
      lng:     lng,
      layer:   p.layer, // 'venue', 'address', 'locality' — used for icon
    };

    await selectDestination(dest);
    setIsLoadingRoute(false);
    setShowSearch(false);
  };

  // ── Tap map to drop pin — ORS reverse geocode ─────────────────────────────
  const handleMapPress = async (e) => {
    if (showSearch) { setShowSearch(false); setSearchResults([]); return; }
    const { latitude, longitude } = e.nativeEvent.coordinate;
    setIsLoadingRoute(true);

    const name = await reverseGeocode(latitude, longitude);

    const dest = {
      id:      `pin_${Date.now()}`,
      name,
      address: name,
      lat:     latitude,
      lng:     longitude,
    };

    await selectDestination(dest);
    setIsLoadingRoute(false);
  };

  // ── Select destination + fetch ORS route ─────────────────────────────────
  const selectDestination = async (dest) => {
    setSelectedDestination(dest);

    mapRef.current?.animateToRegion({
      latitude:       dest.lat,
      longitude:      dest.lng,
      latitudeDelta:  0.04,
      longitudeDelta: 0.04,
    }, 800);

    if (currentLocation) {
      const route = await getRoute(currentLocation, dest);
      if (route) {
        setRouteCoords(route.polyline);
        setRouteInfo({ distance: route.distance, duration: route.duration });
      }
    }
  };

  // ── Start emergency session ───────────────────────────────────────────────
  const handleStartEmergency = () => {
    if (!selectedDestination) {
      Alert.alert('Select Destination', 'Please choose a destination first.');
      return;
    }
    Alert.alert(
      '🚨 Activate Emergency Mode',
      `Destination: ${selectedDestination.name}\n` +
      (routeInfo ? `Distance: ${routeInfo.distance} · ETA: ${routeInfo.duration}\n\n` : '\n') +
      'Traffic signals will be overridden along your route.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Activate', style: 'destructive', onPress: startSession },
      ]
    );
  };

  const startSession = async () => {
    setIsStarting(true);
    try {
      const res = await api.post('/api/driver/session/start', {
        destinationLat:  selectedDestination.lat,
        destinationLng:  selectedDestination.lng,
        destinationName: selectedDestination.name,
        // Send current GPS position so backend fetches ORS route immediately
        // (if not sent, backend fetches on the first GPS ping instead)
        currentLat: currentLocation?.latitude  ?? null,
        currentLng: currentLocation?.longitude ?? null,
      });
      navigation.replace('Emergency', {
        sessionId:   res.data.data.session._id,
        destination: selectedDestination,
        routeCoords,
      });
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to start session.');
    } finally {
      setIsStarting(false);
    }
  };

  if (isLoadingLocation) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#E63946" />
        <Text style={styles.loadingText}>Getting your location…</Text>
      </View>
    );
  }

  const VEHICLE_COLOR = {
    ambulance: '#E63946', fire: '#FF6B35', police: '#2E75B6',
  }[driver?.vehicleType] || '#E63946';

  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      {/* ── OpenStreetMap via react-native-maps ─────────────────────────── */}
      <MapView
        ref={mapRef}
        style={styles.map}
        // No PROVIDER_GOOGLE — uses OSM tiles by default on Android/iOS
        initialRegion={{
          latitude:       currentLocation?.latitude  || 13.0827,
          longitude:      currentLocation?.longitude || 80.2707,
          latitudeDelta:  0.05,
          longitudeDelta: 0.05,
        }}
        onMapReady={() => {}}
        onPress={handleMapPress}
        showsUserLocation
        showsMyLocationButton={false}
        showsTraffic={false}
      >
        {/* ORS route polyline */}
        {routeCoords.length > 0 && (
          <Polyline
            coordinates={routeCoords}
            strokeColor={VEHICLE_COLOR}
            strokeWidth={4}
          />
        )}

        {/* Destination marker */}
        {selectedDestination && (
          <Marker
            coordinate={{ latitude: selectedDestination.lat, longitude: selectedDestination.lng }}
            title={selectedDestination.name}
            pinColor={VEHICLE_COLOR}
          />
        )}
      </MapView>

      {/* Back button */}
      <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
        <Ionicons name="chevron-back" size={22} color="#FFF" />
      </TouchableOpacity>

      {/* Search toggle */}
      <TouchableOpacity style={styles.searchToggle} onPress={() => setShowSearch(v => !v)}>
        <Ionicons name="search" size={20} color="#FFF" />
      </TouchableOpacity>

      {/* OSM attribution — required by OSM license */}
      <View style={styles.osmAttrib}>
        <Text style={styles.osmText}>© OpenStreetMap contributors</Text>
      </View>

      {/* Search panel */}
      {showSearch && (
        <View style={styles.searchPanel}>
          <View style={styles.searchBar}>
            <Ionicons name="search" size={18} color="#8A9BB0" />
            <TextInput
              style={styles.searchInput}
              placeholder="Search hospitals, fire stations…"
              placeholderTextColor="#4A5568"
              value={searchQuery}
              onChangeText={handleSearchChange}
              autoFocus
            />
            {isSearching && <ActivityIndicator size="small" color="#2E75B6" />}
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => { setSearchQuery(''); setSearchResults([]); }}>
                <Ionicons name="close-circle" size={18} color="#4A5568" />
              </TouchableOpacity>
            )}
          </View>

          {searchResults.length > 0 && (
            <FlatList
              style={styles.resultsList}
              data={searchResults}
              keyExtractor={(item, i) => item.properties?.id || String(i)}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => {
                const p    = item.properties || {};
                const name = p.name || p.locality || 'Unknown';
                const sub  = [p.locality, p.county, p.region].filter(Boolean).join(', ');
                const icon = layerToIcon(p.layer);
                return (
                  <TouchableOpacity style={styles.resultItem} onPress={() => handleSelectPlace(item)}>
                    <View style={styles.resultIconBox}>
                      <Ionicons name={icon} size={15} color="#2E75B6" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.resultMain} numberOfLines={1}>{name}</Text>
                      {sub ? <Text style={styles.resultSub} numberOfLines={1}>{sub}</Text> : null}
                    </View>
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>
      )}

      {/* Bottom sheet */}
      <View style={styles.bottomSheet}>
        <View style={styles.sheetHandle} />

        {routeInfo && selectedDestination && (
          <View style={styles.routeInfoBar}>
            <View style={styles.routeStat}>
              <Ionicons name="navigate" size={14} color={VEHICLE_COLOR} />
              <Text style={[styles.routeValue, { color: VEHICLE_COLOR }]}>{routeInfo.distance}</Text>
            </View>
            <View style={styles.routeDivider} />
            <View style={styles.routeStat}>
              <Ionicons name="time" size={14} color={VEHICLE_COLOR} />
              <Text style={[styles.routeValue, { color: VEHICLE_COLOR }]}>{routeInfo.duration}</Text>
            </View>
            <View style={styles.routeDivider} />
            <View style={styles.routeStat}>
              <Ionicons name="location" size={14} color="#8A9BB0" />
              <Text style={styles.routeDestName} numberOfLines={1}>{selectedDestination.name}</Text>
            </View>
          </View>
        )}

        {isLoadingRoute && (
          <View style={styles.routeLoading}>
            <ActivityIndicator size="small" color="#2E75B6" />
            <Text style={styles.routeLoadingText}>Calculating route…</Text>
          </View>
        )}

        {!selectedDestination && !isLoadingRoute && (
          <Text style={styles.sheetTitle}>Select Destination</Text>
        )}

        {/* Quick search chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.presetScroll}
          contentContainerStyle={{ paddingHorizontal: 4, gap: 8 }}>
          {[
            { name: 'Hospital',  icon: 'medical',          query: 'hospital' },
            { name: 'Fire Stn',  icon: 'flame',            query: 'fire station' },
            { name: 'Police',    icon: 'shield-checkmark', query: 'police station' },
            { name: 'Airport',   icon: 'airplane',         query: 'airport' },
          ].map(p => (
            <TouchableOpacity
              key={p.name}
              style={styles.presetChip}
              onPress={() => { setSearchQuery(p.query); setShowSearch(true); handleSearchChange(p.query); }}
            >
              <Ionicons name={p.icon} size={14} color="#8A9BB0" />
              <Text style={styles.presetChipText}>{p.name}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <Text style={styles.mapTip}>💡 Tap map to pin · Search above · Powered by OpenStreetMap</Text>

        <TouchableOpacity
          style={[styles.startButton, { backgroundColor: VEHICLE_COLOR },
            (!selectedDestination || isStarting) && styles.startButtonDisabled]}
          onPress={handleStartEmergency}
          disabled={!selectedDestination || isStarting}
        >
          {isStarting ? <ActivityIndicator color="#FFF" /> : (
            <>
              <Ionicons name="radio-button-on" size={20} color="#FFF" />
              <Text style={styles.startButtonText}>
                {selectedDestination ? `Activate → ${selectedDestination.name.split(',')[0]}` : 'Select a Destination'}
              </Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container:        { flex: 1, backgroundColor: '#0A1628' },
  map:              { flex: 1 },
  loadingContainer: { flex: 1, backgroundColor: '#0A1628', justifyContent: 'center', alignItems: 'center', gap: 16 },
  loadingText:      { color: '#8A9BB0', fontSize: 16 },
  backButton:       { position: 'absolute', top: 56, left: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(10,22,40,0.9)', justifyContent: 'center', alignItems: 'center' },
  searchToggle:     { position: 'absolute', top: 56, right: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(10,22,40,0.9)', justifyContent: 'center', alignItems: 'center' },
  osmAttrib:        { position: 'absolute', bottom: 220, right: 8, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  osmText:          { color: '#fff', fontSize: 9 },
  searchPanel:      { position: 'absolute', top: 110, left: 12, right: 12, backgroundColor: '#0A1628', borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', overflow: 'hidden', maxHeight: 360 },
  searchBar:        { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' },
  searchInput:      { flex: 1, color: '#FFF', fontSize: 15 },
  resultsList:      { maxHeight: 280 },
  resultIconBox:    { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(46,117,182,0.15)', justifyContent: 'center', alignItems: 'center', marginTop: 2 },
  resultMain:       { color: '#FFF', fontSize: 14, fontWeight: '600' },
  resultSub:        { color: '#8A9BB0', fontSize: 12, marginTop: 2 },
  bottomSheet:      { backgroundColor: '#0A1628', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 36, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  sheetHandle:      { width: 40, height: 4, backgroundColor: '#2D3748', borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  sheetTitle:       { fontSize: 16, fontWeight: '700', color: '#FFF', marginBottom: 14 },
  routeInfoBar:     { flexDirection: 'row', alignItems: 'center', backgroundColor: '#132036', borderRadius: 12, padding: 12, marginBottom: 14, gap: 4 },
  routeStat:        { flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1 },
  routeValue:       { fontSize: 14, fontWeight: '700' },
  routeDestName:    { fontSize: 13, color: '#8A9BB0', flex: 1 },
  routeDivider:     { width: 1, height: 16, backgroundColor: 'rgba(255,255,255,0.1)' },
  routeLoading:     { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  routeLoadingText: { color: '#8A9BB0', fontSize: 13 },
  presetScroll:     { marginBottom: 12 },
  presetChip:       { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#132036', borderRadius: 20, paddingVertical: 8, paddingHorizontal: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  presetChipText:   { color: '#8A9BB0', fontSize: 13, fontWeight: '600' },
  mapTip:           { fontSize: 12, color: '#4A5568', textAlign: 'center', marginBottom: 14 },
  startButton:      { borderRadius: 16, height: 54, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10 },
  startButtonDisabled: { opacity: 0.4 },
  startButtonText:  { color: '#FFF', fontSize: 16, fontWeight: '700' },
});

export default MapScreen;
