/*
  GES Code Controller - RELAY BOX firmware (two-box setup, box at the machine)
  -----------------------------------------------------------------------------
  Same firmware for every site. Flash and set up from the app: Sites -> Device setup
  -> "Relay box" (Chrome or Edge on a laptop).

  - Watches this bay in GES Code Controller. When a wash starts (scanner box,
    phone kiosk, plate or camera) it switches the programme relay and every
    vehicle-option relay of that wash TOGETHER for the pulse time.
  - Reads the machine READY and BUSY outputs (via optocouplers) and reports them,
    so the scanner box only accepts codes when the machine is ready.

  Builds:
    ESP32 (ESP32-DEV + relay board):  relays GPIO 26, 27, 32, 33, 25, 14, 13, 23 (active LOW,
                                      relay board JD-VCC jumper removed, VCC 3V3, JD-VCC 5 V)
                                      BUSY opto -> GPIO 4, READY opto -> GPIO 18
    ESP32-S3 (Waveshare W26756):      relays CH1-CH6 = GPIO 1, 2, 41, 42, 45, 46 (active HIGH)
                                      BUSY opto -> GPIO 4, READY opto -> GPIO 5 (Pico header)
  Opto outputs pull the pin LOW when the machine signal is on.

  Serial commands (115200): PING | INFO | CFG {json} | RESET
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <esp_task_wdt.h>

#define FW_VERSION "1.0.2"

#if CONFIG_IDF_TARGET_ESP32S3
  #define BOARD_NAME "W26756"
  const int  DEF_PINS[8] = { 1, 2, 41, 42, 45, 46, -1, -1 };
  const int  DEF_MAX = 6;
  const bool DEF_ACTIVE_LOW = false;
  const int  DEF_BUSY_PIN = 4, DEF_READY_PIN = 5, STATUS_LED = -1;
#else
  #define BOARD_NAME "ESP32+RELAYS"
  const int  DEF_PINS[8] = { 26, 27, 32, 33, 25, 14, 13, 23 };
  const int  DEF_MAX = 8;
  const bool DEF_ACTIVE_LOW = true;
  const int  DEF_BUSY_PIN = 4, DEF_READY_PIN = 18, STATUS_LED = 2;
#endif

const char* DEFAULT_URL  = "https://kksegdssydjfngyztwod.supabase.co";
const char* DEFAULT_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtrc2VnZHNzeWRqZm5neXp0d29kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA4NzY3ODIsImV4cCI6MjEwNjQ1Mjc4Mn0.5Pot_L3GdYFEKX0l8kv1tMlS7qBj_NpRb_LTuCar__o";

String WIFI_SSID, WIFI_PASSWORD, DEVICE_KEY, SUPABASE_URL, SUPABASE_ANON_KEY;
int  BAY_ID = 0, RELAY_COUNT = 6, BUSY_PIN = DEF_BUSY_PIN, READY_PIN = DEF_READY_PIN;
bool RELAY_ACTIVE_LOW = DEF_ACTIVE_LOW, USE_BUSY = false, USE_READY = false, configured = false;
unsigned long PULSE_MS = 1000, POLL_MS = 1000;

Preferences prefs;
String lastFiredId, serialBuf;
unsigned long lastPoll = 0, lastReport = 0, busyChangedAt = 0, readyChangedAt = 0, wifiRetryAt = 0;
bool busyState = false, busyCand = false, readyState = false, readyCand = false;
bool sentBusy = false, sentReady = false, everSent = false;

// ---------------- relays ----------------
void relayWrite(int idx, bool on) {
  if (idx < 0 || idx >= DEF_MAX || DEF_PINS[idx] < 0) return;
  digitalWrite(DEF_PINS[idx], (on ^ RELAY_ACTIVE_LOW) ? HIGH : LOW);
}

void allRelaysOff() { for (int i = 0; i < DEF_MAX; i++) relayWrite(i, false); }

void pulseRelays(const int* relays, int n, unsigned long ms) {
  if (n <= 0) return;
  if (ms < 100 || ms > 30000) ms = PULSE_MS;
  bool on[8] = { false };
  for (int i = 0; i < n; i++) {
    int idx = relays[i] - 1;
    if (idx < 0 || idx >= RELAY_COUNT || idx >= DEF_MAX) idx = 0;
    on[idx] = true;
  }
  Serial.print("[RELAY] On together:");
  for (int i = 0; i < DEF_MAX; i++) if (on[i]) { Serial.printf(" %d", i + 1); relayWrite(i, true); }
  Serial.printf(" for %lu ms\n", ms);
  unsigned long start = millis();
  while (millis() - start < ms) { esp_task_wdt_reset(); delay(10); }
  allRelaysOff();
}

int relaysFromJson(JsonVariantConst arr, int fallback, int* out) {
  int n = 0;
  if (arr.is<JsonArrayConst>()) for (JsonVariantConst v : arr.as<JsonArrayConst>()) { int r = v | 0; if (r >= 1 && r <= 16 && n < 8) out[n++] = r; }
  if (n == 0) out[n++] = fallback;
  return n;
}

int legacyRelay(const String& t) {
  if (t == "standard") return 2;
  if (t == "premium") return 3;
  if (t == "ultimate") return 4;
  return 1;
}

// ---------------- network ----------------
void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) { if (STATUS_LED >= 0) digitalWrite(STATUS_LED, HIGH); return; }
  if (STATUS_LED >= 0) digitalWrite(STATUS_LED, LOW);
  if (millis() < wifiRetryAt) return;
  Serial.println("[WIFI] Connecting...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
}

int postJson(const String& path, const String& body, String& resp) {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(8000);
  if (!http.begin(client, SUPABASE_URL + path)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.POST(body);
  resp = http.getString();
  http.end();
  return code;
}

void pollBay() {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(5000);
  String url = SUPABASE_URL + "/rest/v1/wash_bay_status?select=status,current_wash_type,current_code,current_relay,current_relays,pulse_ms&id=eq." + BAY_ID;
  if (!http.begin(client, url)) return;
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.GET();
  if (code != 200) { Serial.printf("[POLL] HTTP %d\n", code); http.end(); return; }
  JsonDocument doc;
  String body = http.getString();   // getString() handles chunked replies; getStream() does not
  DeserializationError err = deserializeJson(doc, body);
  http.end();
  if (err || !doc.is<JsonArray>() || doc.size() == 0) { Serial.println("[POLL] No bay row - check bay number"); return; }

  unsigned long p = doc[0]["pulse_ms"] | 0;
  String status = doc[0]["status"] | "";
  String washId = doc[0]["current_code"] | "";
  if (status == "washing" && washId.length() && washId != lastFiredId) {
    int relay = doc[0]["current_relay"] | 0;
    if (relay < 1) relay = legacyRelay(doc[0]["current_wash_type"] | "");
    int list[8];
    int n = relaysFromJson(doc[0]["current_relays"], relay, list);
    bool hasMain = false;
    for (int i = 0; i < n; i++) if (list[i] == relay) hasMain = true;
    if (!hasMain) { list[0] = relay; n = 1; }
    lastFiredId = washId;
    prefs.putString("lastFired", lastFiredId);
    Serial.printf("[BAY %d] New wash %s\n", BAY_ID, washId.c_str());
    pulseRelays(list, n, (p >= 100 && p <= 30000) ? p : PULSE_MS);
  }
}

// ---------------- machine READY / BUSY ----------------
bool readPin(int pin) { return digitalRead(pin) == LOW; }   // opto pulls LOW when the signal is on

void handleInputs() {
  if (!USE_BUSY && !USE_READY) return;
  if (USE_BUSY) {
    bool b = readPin(BUSY_PIN);
    if (b != busyCand) { busyCand = b; busyChangedAt = millis(); }
    if (millis() - busyChangedAt >= 300) busyState = busyCand;
  }
  if (USE_READY) {
    bool r = readPin(READY_PIN);
    if (r != readyCand) { readyCand = r; readyChangedAt = millis(); }
    if (millis() - readyChangedAt >= 300) readyState = readyCand;
  } else readyState = !busyState;
  bool changed = !everSent || busyState != sentBusy || readyState != sentReady;
  if ((changed || millis() - lastReport >= 10000) && WiFi.status() == WL_CONNECTED) {
    lastReport = millis();
    String resp;
    String body = String("{\"p_bay\":") + BAY_ID + ",\"p_key\":\"" + DEVICE_KEY + "\",\"p_busy\":" + (busyState ? "true" : "false") + ",\"p_ready\":" + (readyState ? "true" : "false") + "}";
    int code = postJson("/rest/v1/rpc/report_bay_state", body, resp);
    Serial.printf("[STATE] busy=%d ready=%d -> HTTP %d %s\n", busyState, readyState, code, resp.c_str());
    if (code == 200 && resp.indexOf("true") >= 0) { sentBusy = busyState; sentReady = readyState; everSent = true; }
    else if (code == 200) Serial.println("[STATE] Rejected - check bay number / device key");
    else lastReport = millis() - 7000;   // network error: try again in about 3 s
  }
}

// ---------------- settings from the app ----------------
void loadConfig() {
  WIFI_SSID = prefs.getString("ssid", "");
  WIFI_PASSWORD = prefs.getString("pass", "");
  DEVICE_KEY = prefs.getString("key", "");
  SUPABASE_URL = prefs.getString("url", DEFAULT_URL);
  SUPABASE_ANON_KEY = prefs.getString("anon", DEFAULT_ANON);
  BAY_ID = prefs.getInt("bay", 0);
  RELAY_COUNT = constrain(prefs.getInt("relays", 6), 1, DEF_MAX);
  PULSE_MS = constrain(prefs.getInt("pulse", 1000), 100, 30000);
  POLL_MS = constrain(prefs.getInt("poll", 1000), 1000, 10000);
  USE_BUSY = prefs.getBool("busy", false);
  USE_READY = prefs.getBool("ready", false);
  RELAY_ACTIVE_LOW = prefs.getBool("alow", DEF_ACTIVE_LOW);
  BUSY_PIN = prefs.getInt("bpin", DEF_BUSY_PIN);
  READY_PIN = prefs.getInt("rpin", DEF_READY_PIN);
  configured = BAY_ID > 0 && WIFI_SSID.length() > 0;
}

void printInfo() {
  JsonDocument d;
  d["fw"] = FW_VERSION; d["device"] = "GES-RELAY"; d["board"] = BOARD_NAME; d["configured"] = configured;
  d["bay"] = BAY_ID; d["relays"] = RELAY_COUNT; d["pulse"] = PULSE_MS; d["poll"] = POLL_MS;
  d["busy"] = USE_BUSY; d["ready"] = USE_READY; d["machine_busy"] = busyState; d["machine_ready"] = readyState;
  d["busy_pin"] = BUSY_PIN; d["ready_pin"] = READY_PIN; d["active_low"] = RELAY_ACTIVE_LOW;
  d["ssid"] = WIFI_SSID; d["wifi"] = WiFi.status() == WL_CONNECTED; d["rssi"] = WiFi.RSSI(); d["ip"] = WiFi.localIP().toString();
  d["has_key"] = DEVICE_KEY.length() > 0;
  Serial.print("INFO "); serializeJson(d, Serial); Serial.println();
}

void applyConfig(const String& json) {
  JsonDocument d;
  if (deserializeJson(d, json)) { Serial.println("CFG ERROR bad json"); return; }
  int bay = d["bay"] | 0;
  String ssid = d["ssid"] | "";
  if (bay < 1 || !ssid.length()) { Serial.println("CFG ERROR bay and ssid required"); return; }
  prefs.putString("ssid", ssid);
  prefs.putString("pass", d["pass"] | "");
  prefs.putString("key", d["key"] | "");
  if (d["url"].is<const char*>()) prefs.putString("url", d["url"].as<String>());
  if (d["anon"].is<const char*>()) prefs.putString("anon", d["anon"].as<String>());
  prefs.putInt("bay", bay);
  prefs.putInt("relays", constrain((int)(d["relays"] | 6), 1, DEF_MAX));
  prefs.putInt("pulse", constrain((int)(d["pulse"] | 1000), 100, 30000));
  prefs.putInt("poll", constrain((int)(d["poll"] | 1000), 1000, 10000));
  prefs.putBool("busy", d["busy"] | false);
  prefs.putBool("ready", d["ready"] | false);
  if (d["active_low"].is<bool>()) prefs.putBool("alow", d["active_low"].as<bool>());
  if (d["busy_pin"].is<int>()) prefs.putInt("bpin", d["busy_pin"].as<int>());
  if (d["ready_pin"].is<int>()) prefs.putInt("rpin", d["ready_pin"].as<int>());
  prefs.putString("lastFired", "");
  Serial.println("CFG OK"); Serial.flush(); delay(500);
  ESP.restart();
}

void handleSerialLine(String line) {
  line.trim();
  if (!line.length()) return;
  if (line == "PING") { Serial.println("PONG GES-RELAY " FW_VERSION); return; }
  if (line == "INFO") { printInfo(); return; }
  if (line == "RESET") { prefs.clear(); Serial.println("RESET OK"); Serial.flush(); delay(300); ESP.restart(); return; }
  if (line.startsWith("CFG ")) { applyConfig(line.substring(4)); return; }
  Serial.println("Commands: PING | INFO | CFG {json} | RESET");
}

void setup() {
  prefs.begin("ges", false);
  RELAY_ACTIVE_LOW = prefs.getBool("alow", DEF_ACTIVE_LOW);
  for (int i = 0; i < DEF_MAX; i++) if (DEF_PINS[i] >= 0) { pinMode(DEF_PINS[i], OUTPUT); relayWrite(i, false); }
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  loadConfig();
  lastFiredId = prefs.getString("lastFired", "");
  pinMode(BUSY_PIN, INPUT_PULLUP);
  pinMode(READY_PIN, INPUT_PULLUP);
  if (STATUS_LED >= 0) pinMode(STATUS_LED, OUTPUT);
  esp_task_wdt_config_t wdt = { .timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  Serial.println("GES-RELAY " FW_VERSION " " BOARD_NAME " READY");
  if (!configured) Serial.println("NOT CONFIGURED - use the app Device setup");
}

void loop() {
  esp_task_wdt_reset();
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') { if (serialBuf.length()) { handleSerialLine(serialBuf); serialBuf = ""; } }
    else if (serialBuf.length() < 2048) serialBuf += c;
  }
  if (!configured) { delay(10); return; }
  ensureWiFi();
  if (WiFi.status() == WL_CONNECTED && millis() - lastPoll >= POLL_MS) { lastPoll = millis(); pollBay(); }
  handleInputs();
  delay(10);
}
