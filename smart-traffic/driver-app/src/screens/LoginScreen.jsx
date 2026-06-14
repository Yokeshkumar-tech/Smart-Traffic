import React, { useState, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  KeyboardAvoidingView, Platform, ActivityIndicator,
  ScrollView, Animated, Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';

const LoginScreen = ({ navigation }) => {
  const { login } = useAuth();

  const [driverId, setDriverId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errors, setErrors] = useState({});

  const shakeAnim = useRef(new Animated.Value(0)).current;

  // ── Shake animation on error ─────────────────────────────────────────────────
  const triggerShake = () => {
    Animated.sequence([
      Animated.timing(shakeAnim, { toValue: 10, duration: 60, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: -10, duration: 60, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 10, duration: 60, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 0, duration: 60, useNativeDriver: true }),
    ]).start();
  };

  // ── Validate ─────────────────────────────────────────────────────────────────
  const validate = () => {
    const newErrors = {};
    if (!driverId.trim()) newErrors.driverId = 'Driver ID is required';
    else if (!/^DRV-\d{4}$/i.test(driverId.trim())) newErrors.driverId = 'Format: DRV-0001';
    if (!password) newErrors.password = 'Password is required';
    else if (password.length < 6) newErrors.password = 'Password too short';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // ── Submit ───────────────────────────────────────────────────────────────────
  const handleLogin = async () => {
    if (!validate()) { triggerShake(); return; }

    setIsLoading(true);
    setErrors({});

    try {
      await login(driverId.trim().toUpperCase(), password);
      // Navigation is handled automatically by AuthContext state change in AppNavigator
    } catch (error) {
      const message = error.response?.data?.message || 'Login failed. Please check your credentials.';
      setErrors({ general: message });
      triggerShake();
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">

        {/* Header */}
        <View style={styles.header}>
          <View style={styles.logoContainer}>
            <Ionicons name="car-sport" size={48} color="#E63946" />
          </View>
          <Text style={styles.appName}>Smart Traffic</Text>
          <Text style={styles.subtitle}>Emergency Driver Portal</Text>
        </View>

        {/* Card */}
        <Animated.View style={[styles.card, { transform: [{ translateX: shakeAnim }] }]}>
          <Text style={styles.cardTitle}>Sign In</Text>
          <Text style={styles.cardSubtitle}>Enter your credentials to continue</Text>

          {/* General Error */}
          {errors.general && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={18} color="#E63946" />
              <Text style={styles.errorBannerText}>{errors.general}</Text>
            </View>
          )}

          {/* Driver ID Field */}
          <View style={styles.fieldContainer}>
            <Text style={styles.label}>Driver ID</Text>
            <View style={[styles.inputWrapper, errors.driverId && styles.inputError]}>
              <Ionicons name="id-card-outline" size={20} color={errors.driverId ? '#E63946' : '#8A9BB0'} style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                placeholder="DRV-0001"
                placeholderTextColor="#4A5568"
                value={driverId}
                onChangeText={(text) => { setDriverId(text); setErrors(e => ({ ...e, driverId: null })); }}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="next"
              />
            </View>
            {errors.driverId && <Text style={styles.fieldError}>{errors.driverId}</Text>}
          </View>

          {/* Password Field */}
          <View style={styles.fieldContainer}>
            <Text style={styles.label}>Password</Text>
            <View style={[styles.inputWrapper, errors.password && styles.inputError]}>
              <Ionicons name="lock-closed-outline" size={20} color={errors.password ? '#E63946' : '#8A9BB0'} style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                placeholder="Enter your password"
                placeholderTextColor="#4A5568"
                value={password}
                onChangeText={(text) => { setPassword(text); setErrors(e => ({ ...e, password: null })); }}
                secureTextEntry={!showPassword}
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={handleLogin}
              />
              <TouchableOpacity onPress={() => setShowPassword(!showPassword)} style={styles.eyeButton}>
                <Ionicons name={showPassword ? 'eye' : 'eye-off'} size={20} color="#8A9BB0" />
              </TouchableOpacity>
            </View>
            {errors.password && <Text style={styles.fieldError}>{errors.password}</Text>}
          </View>

          {/* Login Button */}
          <TouchableOpacity
            style={[styles.loginButton, isLoading && styles.loginButtonDisabled]}
            onPress={handleLogin}
            disabled={isLoading}
            activeOpacity={0.85}
          >
            {isLoading ? (
              <ActivityIndicator color="#FFF" size="small" />
            ) : (
              <>
                <Text style={styles.loginButtonText}>Continue</Text>
                <Ionicons name="arrow-forward" size={20} color="#FFF" />
              </>
            )}
          </TouchableOpacity>

          {/* Step indicator */}
          <View style={styles.stepRow}>
            <View style={[styles.stepDot, styles.stepActive]} />
          </View>
          <Text style={styles.stepLabel}>Step 1 of 1 — Credentials</Text>
        </Animated.View>

        {/* Footer */}
        <Text style={styles.footer}>
          Credentials are provided by your administrator.{'\n'}
          Do not share your password.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A1628' },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: 24 },

  header: { alignItems: 'center', marginBottom: 36 },
  logoContainer: {
    width: 88, height: 88, borderRadius: 44,
    backgroundColor: 'rgba(230,57,70,0.15)',
    borderWidth: 2, borderColor: 'rgba(230,57,70,0.3)',
    justifyContent: 'center', alignItems: 'center', marginBottom: 16,
  },
  appName: { fontSize: 28, fontWeight: '800', color: '#FFFFFF', letterSpacing: 0.5 },
  subtitle: { fontSize: 14, color: '#8A9BB0', marginTop: 4 },

  card: {
    backgroundColor: '#132036', borderRadius: 20,
    padding: 28, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)',
  },
  cardTitle: { fontSize: 22, fontWeight: '700', color: '#FFFFFF', marginBottom: 4 },
  cardSubtitle: { fontSize: 14, color: '#8A9BB0', marginBottom: 24 },

  errorBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(230,57,70,0.12)', borderRadius: 10,
    padding: 12, marginBottom: 16,
    borderWidth: 1, borderColor: 'rgba(230,57,70,0.3)',
  },
  errorBannerText: { color: '#E63946', fontSize: 14, flex: 1 },

  fieldContainer: { marginBottom: 18 },
  label: { fontSize: 13, color: '#8A9BB0', marginBottom: 8, fontWeight: '600' },
  inputWrapper: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#0D1B2A', borderRadius: 12,
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 14, height: 52,
  },
  inputError: { borderColor: '#E63946' },
  inputIcon: { marginRight: 10 },
  input: { flex: 1, color: '#FFFFFF', fontSize: 15 },
  eyeButton: { padding: 4 },
  fieldError: { color: '#E63946', fontSize: 12, marginTop: 5 },

  loginButton: {
    backgroundColor: '#E63946', borderRadius: 14, height: 54,
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8,
    marginTop: 8, shadowColor: '#E63946', shadowOpacity: 0.4, shadowRadius: 12, elevation: 6,
  },
  loginButtonDisabled: { opacity: 0.6 },
  loginButtonText: { color: '#FFF', fontSize: 17, fontWeight: '700' },

  stepRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 24, gap: 8 },
  stepDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.15)' },
  stepActive: { backgroundColor: '#E63946', width: 24 },
  stepLine: { width: 40, height: 2, backgroundColor: 'rgba(255,255,255,0.08)' },
  stepLabel: { textAlign: 'center', color: '#4A5568', fontSize: 12, marginTop: 8 },

  footer: { textAlign: 'center', color: '#4A5568', fontSize: 12, marginTop: 24, lineHeight: 18 },
});

export default LoginScreen;
