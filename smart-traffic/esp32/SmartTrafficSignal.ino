#include <WiFi.h>
#include <WiFiClient.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <esp_task_wdt.h>

// ─── WIFI (WOKWI FIX) ─────────────────────────────
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

// ─── MQTT ─────────────────────────────────────────
const char* MQTT_BROKER = "broker.hivemq.com";
const int MQTT_PORT = 1883;
const char* SIGNAL_ID = "SIG-001";
const char* CMD_TOPIC = "traffic/signal/SIG-001";
const char* STATUS_TOPIC = "traffic/signal/SIG-001/status";
const char* EMERGENCY_TOPIC = "traffic/emergency/stop";

// ─── PINS ─────────────────────────────────────────
#define RED_PIN 18
#define YELLOW_PIN 19
#define GREEN_PIN 5
#define BUZZER_PIN 23

LiquidCrystal_I2C lcd(0x27, 16, 2);

// ─── STATES ───────────────────────────────────────
enum SignalState { STATE_RED, STATE_YELLOW, STATE_GREEN };
SignalState currentState = STATE_RED;
bool isOverride = false;
unsigned long overrideEndTime = 0;

// ─── TIMING ───────────────────────────────────────
unsigned long lastChange = 0;
unsigned long lastHeartbeat = 0;

// ─── MQTT ─────────────────────────────────────────
WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

// ─── FUNCTIONS ────────────────────────────────────
void setLight(SignalState state) {
  digitalWrite(RED_PIN, LOW);
  digitalWrite(YELLOW_PIN, LOW);
  digitalWrite(GREEN_PIN, LOW);

  lcd.clear();
  lcd.setCursor(0, 0);

  if (state == STATE_RED) {
    digitalWrite(RED_PIN, HIGH);
    Serial.println("STATE: RED");
    lcd.print("SIGNAL: RED");
  }
  else if (state == STATE_GREEN) {
    digitalWrite(GREEN_PIN, HIGH);
    Serial.println("STATE: GREEN");
    lcd.print("SIGNAL: GREEN");
  }
  else {
    digitalWrite(YELLOW_PIN, HIGH);
    Serial.println("STATE: YELLOW");
    lcd.print("SIGNAL: YELLOW");
  }

  if (isOverride) {
    lcd.setCursor(0, 1);
    lcd.print("EMERGENCY MODE");
  }

  currentState = state;
  lastChange = millis();
}

void sendHeartbeat() {
  StaticJsonDocument<200> doc;
  doc["signalId"] = SIGNAL_ID;
  doc["state"] = (currentState == STATE_RED) ? "RED" : (currentState == STATE_GREEN ? "GREEN" : "YELLOW");
  doc["isOverride"] = isOverride;
  doc["uptime"] = millis() / 1000;

  char buffer[256];
  serializeJson(doc, buffer);
  mqttClient.publish(STATUS_TOPIC, buffer);
  lastHeartbeat = millis();
}

void callback(char* topic, byte* payload, unsigned int length) {
  Serial.print("Message arrived [");
  Serial.print(topic);
  Serial.print("] ");
  
  StaticJsonDocument<256> doc;
  DeserializationError error = deserializeJson(doc, payload, length);

  if (error) {
    Serial.print("deserializeJson() failed: ");
    Serial.println(error.c_str());
    return;
  }

  String action = doc["action"] | "";
  int duration = doc["duration"] | 0;

  if (action == "GREEN") {
    Serial.println("EMERGENCY GREEN REQUESTED");
    isOverride = true;
    overrideEndTime = millis() + (duration * 1000);
    
    // Safe transition to Green
    if (currentState == STATE_RED) {
      setLight(STATE_YELLOW);
      delay(2000); // Quick transition
    }
    setLight(STATE_GREEN);
    digitalWrite(BUZZER_PIN, HIGH);
  } 
  else if (action == "RED_OVERRIDE") {
    Serial.println("EMERGENCY RED (CROSS-BLOCK) REQUESTED");
    isOverride = true;
    overrideEndTime = millis() + (duration * 1000);
    setLight(STATE_RED);
    digitalWrite(BUZZER_PIN, LOW);
  }
  else if (action == "STOP" || action == "NORMAL") {
    Serial.println("REVERTING TO NORMAL");
    isOverride = false;
    digitalWrite(BUZZER_PIN, LOW);
  }
}

void reconnect() {
  while (!mqttClient.connected()) {
    Serial.print("Attempting MQTT connection...");
    String clientId = "ESP32-Signal-";
    clientId += SIGNAL_ID;
    
    if (mqttClient.connect(clientId.c_str())) {
      Serial.println("connected");
      mqttClient.subscribe(CMD_TOPIC);
      mqttClient.subscribe(EMERGENCY_TOPIC);
      sendHeartbeat();
    } else {
      Serial.print("failed, rc=");
      Serial.print(mqttClient.state());
      Serial.println(" try again in 5 seconds");
      delay(5000);
    }
  }
}

void connectWiFi() {
  Serial.print("Connecting to WiFi: ");
  Serial.println(WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected");
  Serial.print("IP address: ");
  Serial.println(WiFi.localIP());
}

void setup() {
  Serial.begin(115200);

  pinMode(RED_PIN, OUTPUT);
  pinMode(YELLOW_PIN, OUTPUT);
  pinMode(GREEN_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);

  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();
  lcd.print("SYSTEM STARTING");

  connectWiFi();

  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(callback);

  // Watchdog setup
  esp_task_wdt_config_t wdt_config = {
    .timeout_ms = 30000,
    .idle_core_mask = (1 << portNUM_PROCESSORS) - 1,
    .trigger_panic = true
  };
  esp_task_wdt_init(&wdt_config);
  esp_task_wdt_add(NULL);

  setLight(STATE_RED);
}

void loop() {
  esp_task_wdt_reset();

  if (!mqttClient.connected()) {
    reconnect();
  }
  mqttClient.loop();

  unsigned long now = millis();

  // Periodic heartbeat (every 10 seconds)
  if (now - lastHeartbeat > 10000) {
    sendHeartbeat();
  }

  // Handle Override Timeout
  if (isOverride && now > overrideEndTime) {
    Serial.println("Override duration expired");
    isOverride = false;
    digitalWrite(BUZZER_PIN, LOW);
  }

  // Traffic cycle (only if not in override)
  if (!isOverride) {
    if (currentState == STATE_RED && now - lastChange > 10000) { // RED for 10s
      setLight(STATE_GREEN);
    }
    else if (currentState == STATE_GREEN && now - lastChange > 10000) { // GREEN for 10s
      setLight(STATE_YELLOW);
    }
    else if (currentState == STATE_YELLOW && now - lastChange > 3000) { // YELLOW for 3s
      setLight(STATE_RED);
    }
  }
}