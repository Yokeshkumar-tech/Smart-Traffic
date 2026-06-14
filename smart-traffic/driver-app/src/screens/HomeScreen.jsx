import React, { useState, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  ScrollView, Alert, Animated, ActivityIndicator
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';

const VEHICLE_ICONS = {
  ambulance: 'medkit',
  fire: 'flame',
  police: 'shield-checkmark',
};

const VEHICLE_COLORS = {
  ambulance: '#E63946',
  fire: '#FF6B35',
  police: '#2E75B6',
};

const HomeScreen = ({ navigation }) => {
  const { driver, logout } = useAuth();
  const [activeSession, setActiveSession] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const pulseAnim = React.useRef(new Animated.Value(1)).current;

  const vehicleColor = VEHICLE_COLORS[driver?.vehicleType] || '#E63946';
  const vehicleIcon = VEHICLE_ICONS[driver?.vehicleType] || 'car-sport';

  // ── Pulse animation for emergency indicator ───────────────────────────────────
  useEffect(() => {
    if (activeSession) {
      const pulse = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.2, duration: 700, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 700, useNativeDriver: true }),
        ])
      );
      pulse.start();
      return () => pulse.stop();
    }
  }, [activeSession]);

  // Use a ref to store activeSession id to prevent multiple alerts
  const activeSessionIdRef = React.useRef(null);

  useEffect(() => {
    checkActiveSession();
    const interval = setInterval(() => {
      checkActiveSession();
    }, 5000); // Poll every 5 seconds
    return () => clearInterval(interval);
  }, []);

  const checkActiveSession = async () => {
    try {
      const response = await api.get('/api/driver/session/active', {
          headers: { 'Cache-Control': 'no-cache' }
      });
      if (response.data.data?.session) {
        const session = response.data.data.session;
        if (activeSessionIdRef.current !== session._id) {
          activeSessionIdRef.current = session._id;
          setActiveSession(session);
          const isDual = session.patientName && session.hospitalName;
          const msg = isDual 
            ? `Admin assigned you a route: First to ${session.patientName}, then to ${session.hospitalName}.`
            : `Admin has assigned you an emergency route to ${session.destinationName}.`;

          Alert.alert('Emergency Dispatched!', msg, [
            { text: 'Start Driving', onPress: () => navigation.navigate('Emergency', { sessionId: session._id, sessionData: session }) }
          ]);
        } else {
          setActiveSession(session);
        }
      } else {
        activeSessionIdRef.current = null;
        setActiveSession(null);
      }
    } catch (error) {
      // No active session is fine
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogout = () => {
    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: logout },
      ]
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>

        {/* Header */}
        <View style={styles.header}>
          <View>
            <Text style={styles.greeting}>Good {getTimeOfDay()},</Text>
            <Text style={styles.driverName}>{driver?.name}</Text>
          </View>
          <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
            <Ionicons name="log-out-outline" size={22} color="#8A9BB0" />
          </TouchableOpacity>
        </View>

        {/* Driver ID Badge */}
        <View style={[styles.driverBadge, { borderColor: vehicleColor + '40' }]}>
          <View style={[styles.vehicleIconContainer, { backgroundColor: vehicleColor + '20' }]}>
            <Ionicons name={vehicleIcon} size={32} color={vehicleColor} />
          </View>
          <View style={styles.badgeInfo}>
            <Text style={styles.badgeId}>{driver?.driverId}</Text>
            <Text style={[styles.badgeVehicle, { color: vehicleColor }]}>
              {driver?.vehicleType?.charAt(0).toUpperCase() + driver?.vehicleType?.slice(1)} Driver
            </Text>
          </View>
          <View style={styles.statusIndicator}>
            <View style={styles.statusDotGreen} />
            <Text style={styles.statusText}>Active</Text>
          </View>
        </View>

        {/* Active Session Warning */}
        {activeSession && (
          <View style={styles.activeSessionBanner}>
            <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
              <Ionicons name="radio-button-on" size={18} color="#E63946" />
            </Animated.View>
            <Text style={styles.activeSessionText}>Emergency session in progress</Text>
            <TouchableOpacity onPress={() => navigation.navigate('Emergency', { sessionId: activeSession._id, sessionData: activeSession })}>
              <Text style={styles.activeSessionLink}>Resume →</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Main Action */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Emergency Control</Text>

          <View style={[styles.emergencyCard, { borderColor: vehicleColor + '50' }]}>
            <View style={[styles.emergencyIconBg, { backgroundColor: vehicleColor + '15' }]}>
              {activeSession ? (
                <Ionicons name="car" size={36} color={vehicleColor} />
              ) : (
                <ActivityIndicator size="large" color={vehicleColor} />
              )}
            </View>
            <Text style={styles.emergencyCardTitle}>
              {activeSession ? 'Session Active' : 'Waiting for Dispatch'}
            </Text>
            <Text style={styles.emergencyCardSub}>
              {activeSession
                ? (activeSession.patientName 
                    ? `Pickup: ${activeSession.patientName}\nDropoff: ${activeSession.hospitalName}`
                    : `Route to ${activeSession.destinationName} assigned`)
                : 'Admin will initialize your emergency session'}
            </Text>
          </View>
        </View>

        {/* Info Cards */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>System Status</Text>
          <View style={styles.infoGrid}>
            <InfoCard icon="wifi" label="Connection" value="Online" color="#2ECC71" />
            <InfoCard icon="location" label="GPS" value="Ready" color="#2E75B6" />
            <InfoCard icon="flash" label="Mode" value="Standby" color="#F0A500" />
            <InfoCard icon="shield-checkmark" label="Auth" value="Verified" color="#2ECC71" />
          </View>
        </View>

        {/* Instructions */}
        <View style={styles.instructionsCard}>
          <Text style={styles.instructionsTitle}>
            <Ionicons name="information-circle" size={16} color="#2E75B6" /> How it works
          </Text>
          {[
            'Wait for control center to assign a destination',
            'You will receive a notification when dispatched',
            'Traffic signals along your route auto-override',
            'GPS is streamed every 3 seconds to control center',
            'Tap Stop when you reach the destination',
          ].map((step, i) => (
            <View key={i} style={styles.instructionItem}>
              <View style={styles.instructionNum}><Text style={styles.instructionNumText}>{i + 1}</Text></View>
              <Text style={styles.instructionText}>{step}</Text>
            </View>
          ))}
        </View>

      </ScrollView>
    </View>
  );
};

const InfoCard = ({ icon, label, value, color }) => (
  <View style={styles.infoCard}>
    <Ionicons name={icon} size={20} color={color} />
    <Text style={styles.infoCardValue}>{value}</Text>
    <Text style={styles.infoCardLabel}>{label}</Text>
  </View>
);

const getTimeOfDay = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Morning';
  if (hour < 17) return 'Afternoon';
  return 'Evening';
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A1628' },
  scrollContent: { padding: 24, paddingTop: 60, paddingBottom: 40 },

  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 },
  greeting: { fontSize: 14, color: '#8A9BB0' },
  driverName: { fontSize: 26, fontWeight: '800', color: '#FFF' },
  logoutButton: { width: 44, height: 44, backgroundColor: '#132036', borderRadius: 12, justifyContent: 'center', alignItems: 'center' },

  driverBadge: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#132036', borderRadius: 16, padding: 16,
    borderWidth: 1, marginBottom: 20,
  },
  vehicleIconContainer: { width: 56, height: 56, borderRadius: 14, justifyContent: 'center', alignItems: 'center', marginRight: 14 },
  badgeInfo: { flex: 1 },
  badgeId: { fontSize: 18, fontWeight: '700', color: '#FFF' },
  badgeVehicle: { fontSize: 13, fontWeight: '600', marginTop: 2 },
  statusIndicator: { alignItems: 'center', gap: 4 },
  statusDotGreen: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#2ECC71' },
  statusText: { fontSize: 11, color: '#2ECC71', fontWeight: '600' },

  activeSessionBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: 'rgba(230,57,70,0.12)', borderRadius: 12, padding: 14,
    borderWidth: 1, borderColor: 'rgba(230,57,70,0.3)', marginBottom: 20,
  },
  activeSessionText: { flex: 1, color: '#FFF', fontSize: 14 },
  activeSessionLink: { color: '#E63946', fontWeight: '700', fontSize: 14 },

  section: { marginBottom: 24 },
  sectionTitle: { fontSize: 13, color: '#8A9BB0', fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 14 },

  emergencyCard: {
    backgroundColor: '#132036', borderRadius: 20, padding: 24,
    borderWidth: 1, alignItems: 'center',
  },
  emergencyIconBg: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', marginBottom: 16 },
  emergencyCardTitle: { fontSize: 20, fontWeight: '800', color: '#FFF', marginBottom: 6 },
  emergencyCardSub: { fontSize: 14, color: '#8A9BB0', textAlign: 'center', lineHeight: 20 },
  emergencyArrow: { width: 40, height: 40, borderRadius: 20, justifyContent: 'center', alignItems: 'center', marginTop: 16 },

  infoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  infoCard: {
    flex: 1, minWidth: '45%', backgroundColor: '#132036',
    borderRadius: 14, padding: 16, alignItems: 'center', gap: 6,
  },
  infoCardValue: { fontSize: 15, fontWeight: '700', color: '#FFF' },
  infoCardLabel: { fontSize: 12, color: '#8A9BB0' },

  instructionsCard: { backgroundColor: '#132036', borderRadius: 16, padding: 20 },
  instructionsTitle: { fontSize: 14, fontWeight: '700', color: '#8A9BB0', marginBottom: 14 },
  instructionItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
  instructionNum: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#2E75B6', justifyContent: 'center', alignItems: 'center', marginTop: 1 },
  instructionNumText: { color: '#FFF', fontSize: 11, fontWeight: '700' },
  instructionText: { flex: 1, color: '#CBD5E0', fontSize: 14, lineHeight: 20 },
});

export default HomeScreen;
