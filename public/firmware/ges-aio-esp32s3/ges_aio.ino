/*
  GES Code Controller - ALL-IN-ONE firmware (ESP32-S3 + QR scanner + 20x4 LCD + up to 16 relays)
  ------------------------------------------------------------------------------------------
  Same firmware for every site. Flash and set up from the app: Sites -> Device setup
  (Chrome or Edge on a laptop, ESP32-S3 plugged into its "UART"/"COM" USB-C port).
  The app sends the site's settings (WiFi, bay, relays, device key) over USB and they
  are stored on the ESP32, so settings can be changed later without re-flashing.

  Customer holds the QR slip / phone under the scanner, the ESP32-S3 checks the code with
  GES Code Controller, shows the result on the LCD and pulses the relay for that wash.
  Washes started another way (phone kiosk page, plate, ALPR) are picked up and fired too.
  Test without a scanner: type the 6-digit code in a serial monitor (115200, "Newline").

  Board: ESP32-S3 DevKitC-1 (N8R8 / N16R8 / N8). Arduino: "ESP32S3 Dev Module", USB CDC On Boot: Disabled.
  Libraries: ArduinoJson (v7), LiquidCrystal I2C (Frank de Brabander).

  Wiring (see "GES 16 Relay Site Kit" PDF):
    Relays 1-8   -> GPIO 4, 5, 6, 7, 15, 16, 17, 18   (relay board A IN1-IN8)
    Relays 9-16  -> GPIO 8, 9, 10, 11, 12, 13, 14, 21 (relay board B IN1-IN8)
    Relay boards: JD-VCC jumper REMOVED, VCC = 3V3, JD-VCC = 5 V, GND = 0 V (relays ON when pin LOW)
    Scanner TX -> GPIO 1, scanner RX -> GPIO 2, VCC 5 V, GND
    LCD SDA -> GPIO 41, SCL -> GPIO 42, VCC 3V3, GND
    Busy opto OUT  -> GPIO 40 (LOW = machine busy/washing), OUT GND -> GND
    Ready opto OUT -> GPIO 39 (LOW = machine ready for a wash), OUT GND -> GND

  Serial commands (115200): PING | INFO | CFG {json} | RESET
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <esp_task_wdt.h>

#define FW_VERSION "1.1.1"

// Fixed hardware
const int  RELAY_PINS[16] = { 4, 5, 6, 7, 15, 16, 17, 18, 8, 9, 10, 11, 12, 13, 14, 21 };
const bool RELAY_ACTIVE_LOW = true;
const int  SCANNER_RX = 1, SCANNER_TX = 2;
const long SCANNER_BAUD = 9600;
const int  LCD_SDA = 41, LCD_SCL = 42;
const uint8_t LCD_ADDR = 0x27;                   // most I2C backpacks; some use 0x3F
const unsigned long RESULT_SHOW_MS = 6000;
const int  BUSY_PIN = 40;                        // machine BUSY output (via opto), LOW = washing
const bool BUSY_ACTIVE_LOW = true;
const int  READY_PIN = 39;                       // machine READY output (via opto), LOW = ready for a wash
const bool READY_ACTIVE_LOW = true;

// Defaults (overridable from the app)
const char* DEFAULT_URL  = "https://kksegdssydjfngyztwod.supabase.co";
const char* DEFAULT_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtrc2VnZHNzeWRqZm5neXp0d29kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA4NzY3ODIsImV4cCI6MjEwNjQ1Mjc4Mn0.5Pot_L3GdYFEKX0l8kv1tMlS7qBj_NpRb_LTuCar__o";

// Settings stored on the ESP32 (sent by the app)
String WIFI_SSID, WIFI_PASSWORD, SITE_TITLE, DEVICE_KEY, SUPABASE_URL, SUPABASE_ANON_KEY;
int  BAY_ID = 0;
int  RELAY_COUNT = 4;
unsigned long DEFAULT_PULSE_MS = 1000, POLL_MS = 3000;
bool USE_BUSY_INPUT = false;
bool USE_READY_INPUT = false;
bool configured = false;

LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
HardwareSerial Scanner(1);
Preferences prefs;

String lastFiredId = "";            // last wash id this box fired (kept across reboots)
String scanBuf, serialBuf;
String lastCode;
unsigned long lastCodeAt = 0, lastByte = 0, lastPoll = 0, showUntil = 0, resetAt = 0;
unsigned long sitePulseMs = DEFAULT_PULSE_MS;
bool busyState = false, busyCandidate = false, busySent = false, busyEverSent = false;
bool readyState = false, readyCandidate = false, readySent = false;
unsigned long readyChangedAt = 0;
unsigned long busyChangedAt = 0, lastBusyReport = 0;

// ---------------- relays ----------------
void relayWrite(int idx, bool on) {
  digitalWrite(RELAY_PINS[idx], (on ^ RELAY_ACTIVE_LOW) ? HIGH : LOW);
}

int legacyRelay(const String& t) {   // older washes without a relay number
  if (t == "basic") return 0;
  if (t == "standard") return 1;
  if (t == "premium") return 2;
  if (t == "ultimate") return 3;
  return 0;
}

void pulseRelay(int relayNumber, unsigned long ms) {
  int idx = relayNumber - 1;
  if (idx < 0 || idx >= RELAY_COUNT) idx = 0;     // out of range -> relay 1
  if (ms < 100 || ms > 30000) ms = DEFAULT_PULSE_MS;
  Serial.printf("[RELAY] Relay %d (GPIO %d) for %lu ms\n", idx + 1, RELAY_PINS[idx], ms);
  relayWrite(idx, true);
  unsigned long start = millis();
  while (millis() - start < ms) { esp_task_wdt_reset(); delay(10); }
  relayWrite(idx, false);
}

// Switch several relays together (programme + vehicle options) for the same time
void pulseRelays(const int* relays, int n, unsigned long ms) {
  if (n <= 0) return;
  if (ms < 100 || ms > 30000) ms = DEFAULT_PULSE_MS;
  bool on[16] = { false };
  for (int i = 0; i < n; i++) {
    int idx = relays[i] - 1;
    if (idx < 0 || idx >= RELAY_COUNT) idx = 0;   // out of range -> relay 1
    on[idx] = true;
  }
  Serial.print("[RELAY] On together:");
  for (int i = 0; i < 16; i++) if (on[i]) { Serial.printf(" %d", i + 1); relayWrite(i, true); }
  Serial.printf(" for %lu ms\n", ms);
  unsigned long start = millis();
  while (millis() - start < ms) { esp_task_wdt_reset(); delay(10); }
  for (int i = 0; i < 16; i++) relayWrite(i, false);
}

// Read relays from a JSON array (e.g. "relays":[1,4,5]); falls back to a single relay
int relaysFromJson(JsonVariantConst arr, int fallback, int* out) {
  int n = 0;
  if (arr.is<JsonArrayConst>()) for (JsonVariantConst v : arr.as<JsonArrayConst>()) { int r = v | 0; if (r >= 1 && r <= 16 && n < 16) out[n++] = r; }
  if (n == 0) out[n++] = fallback;
  return n;
}

void rememberFired(const String& id) {
  lastFiredId = id;
  prefs.putString("lastFired", lastFiredId);
}

// ---------------- LCD ----------------
String center(const String& s) {
  String t = s.substring(0, 20);
  int pad = (20 - t.length()) / 2;
  String out;
  for (int i = 0; i < pad; i++) out += ' ';
  out += t;
  return out;
}

void lcdLines(const String& l1, const String& l2 = "", const String& l3 = "", const String& l4 = "") {
  lcd.clear();
  String lines[4] = { l1, l2, l3, l4 };
  for (int i = 0; i < 4; i++) { lcd.setCursor(0, i); lcd.print(lines[i].substring(0, 20)); }
}

void showIdle() {
  if (USE_BUSY_INPUT && busyState) lcdLines(center(SITE_TITLE), "", center("WASHING"), center("Please wait"));
  else if (USE_READY_INPUT && !readyState) lcdLines(center(SITE_TITLE), "", center("MACHINE NOT READY"), center("Please wait"));
  else lcdLines(center(SITE_TITLE), "", center("Scan your QR code"), center("under the scanner"));
}

void showMessage(const String& title, const String& msg) {
  String l[3] = { "", "", "" };
  String words = msg + " ";
  int line = 0;
  String cur;
  while (words.length() && line < 3) {
    int sp = words.indexOf(' ');
    String w = words.substring(0, sp);
    words = words.substring(sp + 1);
    if ((int)(cur.length() + w.length() + (cur.length() ? 1 : 0)) > 20) { l[line++] = cur; cur = w; }
    else { if (cur.length()) cur += " "; cur += w; }
  }
  if (line < 3) l[line] = cur;
  lcdLines(center(title), l[0], l[1], l[2]);
  showUntil = millis() + RESULT_SHOW_MS;
}

// ---------------- network ----------------
void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  lcdLines(center(SITE_TITLE), "", center("Connecting WiFi..."));
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) { esp_task_wdt_reset(); delay(250); }
  if (WiFi.status() == WL_CONNECTED) showIdle();
  else lcdLines(center(SITE_TITLE), "", center("No WiFi - retrying"));
}

int postJson(const String& path, const String& body, String& resp) {
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(client, String(SUPABASE_URL) + path)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.POST(body);
  resp = http.getString();
  http.end();
  return code;
}

void resetBayIdle() {   // clears the bay on the dashboard (server only allows this after 8 s)
  String resp;
  postJson("/rest/v1/rpc/reset_bay_idle", String("{\"p_bay_id\":") + BAY_ID + "}", resp);
}

// ---------------- code check ----------------
void validateCode(const String& code) {
  lcdLines(center(SITE_TITLE), "", center("Checking code"), center(code));
  String resp;
  int status = postJson("/functions/v1/validate-code", String("{\"code\":\"") + code + "\",\"site_id\":" + BAY_ID + "}", resp);
  Serial.printf("[KIOSK] %s -> HTTP %d %s\n", code.c_str(), status, resp.c_str());
  if (status < 0) { showMessage("ERROR", "Could not reach server. Please try again."); return; }

  JsonDocument doc;
  if (deserializeJson(doc, resp)) { showMessage("ERROR", "Server error. Please try again."); return; }

  if (doc["valid"] | false) {
    String wash = doc["wash_name"] | "Wash";
    int relay = doc["relay"] | 0;
    if (relay < 1) relay = legacyRelay(doc["wash_type"] | "") + 1;
    String washId = doc["wash_id"] | "";
    showMessage("WASH STARTING", wash + " - please drive in slowly");
    if (washId.length()) rememberFired(washId);   // so the bay poll doesn't fire it twice
    int list[16];
    int n = relaysFromJson(doc["relays"], relay, list);
    pulseRelays(list, n, sitePulseMs);
    resetAt = millis() + 12000;
    return;
  }
  if (doc["not_ready"] | false) {
    showMessage("NOT READY", doc["error"] | "Machine not ready. Your code was NOT used.");
    return;
  }
  if (doc["busy"] | false) {
    int wait = doc["wait_seconds"] | 0;
    String m = "Machine busy. Your code was NOT used.";
    if (wait >= 90) m += String(" Wait about ") + String((wait + 59) / 60) + " min";
    else if (wait > 0) m += String(" Wait ") + String(wait) + " sec";
    showMessage("PLEASE WAIT", m);
    return;
  }
  String err = doc["error"] | "Code not valid";
  showMessage("NOT ACCEPTED", err);
}

void handleScan(String raw) {
  raw.trim();
  String code;
  for (size_t i = 0; i < raw.length(); i++) if (isDigit(raw[i])) code += raw[i];
  if (code.length() != 6) { showMessage("NOT A WASH CODE", "Please scan the QR on your wash slip."); return; }
  if (USE_BUSY_INPUT && busyState) { showMessage("WASHING", "Machine busy washing. Please wait. Your code was NOT used."); return; }
  if (USE_READY_INPUT && !readyState) { showMessage("NOT READY", "Machine not ready. Please wait. Your code was NOT used."); return; }
  if (code == lastCode && millis() - lastCodeAt < 8000) return;   // ignore double reads
  lastCode = code;
  lastCodeAt = millis();
  ensureWiFi();
  if (WiFi.status() != WL_CONNECTED) { showMessage("OFFLINE", "No internet. Please call the attendant."); return; }
  validateCode(code);
}

// ---------------- washes started elsewhere (phone kiosk, plate, camera) ----------------
void pollBay() {
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(5000);
  String url = String(SUPABASE_URL) + "/rest/v1/wash_bay_status?select=status,current_wash_type,current_code,current_relay,current_relays,current_wash_name,pulse_ms&id=eq." + BAY_ID;
  if (!http.begin(client, url)) return;
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.GET();
  if (code != 200) { Serial.printf("[POLL] HTTP %d\n", code); http.end(); return; }
  JsonDocument doc;
  String body = http.getString();   // getString() handles chunked replies; getStream() does not
  DeserializationError err = deserializeJson(doc, body);
  http.end();
  if (err || !doc.is<JsonArray>() || doc.size() == 0) { Serial.println("[POLL] No bay row - check BAY_ID"); return; }

  unsigned long p = doc[0]["pulse_ms"] | 0;
  if (p >= 100 && p <= 30000) sitePulseMs = p;

  String status = doc[0]["status"] | "";
  String washId = doc[0]["current_code"] | "";
  if (status == "washing" && washId.length() && washId != lastFiredId) {
    int relay = doc[0]["current_relay"] | 0;
    if (relay < 1) relay = legacyRelay(doc[0]["current_wash_type"] | "") + 1;
    String name = doc[0]["current_wash_name"] | "Wash";
    Serial.printf("[BAY %d] Started elsewhere: %s -> relay %d\n", BAY_ID, washId.c_str(), relay);
    showMessage("WASH STARTING", name);
    rememberFired(washId);
    int list[16];
    int n = relaysFromJson(doc[0]["current_relays"], relay, list);
    bool hasMain = false;                         // ignore a stale relay list that doesn't match this wash
    for (int i = 0; i < n; i++) if (list[i] == relay) hasMain = true;
    if (!hasMain) { list[0] = relay; n = 1; }
    pulseRelays(list, n, sitePulseMs);
  }
}

// ---------------- machine busy input ----------------
bool readPin(int pin, bool activeLow) {
  bool level = digitalRead(pin) == HIGH;
  return activeLow ? !level : level;
}

bool reportState(bool busy, bool ready) {
  String resp;
  String body = String("{\"p_bay\":") + BAY_ID + ",\"p_key\":\"" + DEVICE_KEY + "\",\"p_busy\":" + (busy ? "true" : "false") + ",\"p_ready\":" + (ready ? "true" : "false") + "}";
  int code = postJson("/rest/v1/rpc/report_bay_state", body, resp);
  Serial.printf("[STATE] busy=%d ready=%d -> HTTP %d %s\n", busy, ready, code, resp.c_str());
  if (code == 200 && resp.indexOf("false") >= 0) Serial.println("[STATE] Rejected - check BAY_ID / DEVICE_KEY");
  return code == 200 && resp.indexOf("true") >= 0;
}

// Machine BUSY and READY inputs: debounce, update the LCD, report to the app
void handleMachineInputs() {
  if (!USE_BUSY_INPUT && !USE_READY_INPUT) return;
  bool changedLocal = false;
  if (USE_BUSY_INPUT) {
    bool b = readPin(BUSY_PIN, BUSY_ACTIVE_LOW);
    if (b != busyCandidate) { busyCandidate = b; busyChangedAt = millis(); }
    if (millis() - busyChangedAt >= 300 && busyState != busyCandidate) { busyState = busyCandidate; changedLocal = true; }
  }
  if (USE_READY_INPUT) {
    bool r = readPin(READY_PIN, READY_ACTIVE_LOW);
    if (r != readyCandidate) { readyCandidate = r; readyChangedAt = millis(); }
    if (millis() - readyChangedAt >= 300 && readyState != readyCandidate) { readyState = readyCandidate; changedLocal = true; }
  } else {
    readyState = !busyState;   // no ready wire: ready whenever not busy
  }
  if (changedLocal && !showUntil) showIdle();
  bool changed = !busyEverSent || busyState != busySent || readyState != readySent;
  bool heartbeat = millis() - lastBusyReport >= 20000;
  if ((changed || heartbeat) && WiFi.status() == WL_CONNECTED) {
    lastBusyReport = millis();
    if (reportState(busyState, readyState)) { busySent = busyState; readySent = readyState; busyEverSent = true; }
  }
}

// ---------------- settings from the app ----------------
void loadConfig() {
  WIFI_SSID         = prefs.getString("ssid", "");
  WIFI_PASSWORD     = prefs.getString("pass", "");
  SITE_TITLE        = prefs.getString("title", "GES CODE CONTROLLER");
  DEVICE_KEY        = prefs.getString("key", "");
  SUPABASE_URL      = prefs.getString("url", DEFAULT_URL);
  SUPABASE_ANON_KEY = prefs.getString("anon", DEFAULT_ANON);
  BAY_ID            = prefs.getInt("bay", 0);
  RELAY_COUNT       = constrain(prefs.getInt("relays", 4), 1, 16);
  DEFAULT_PULSE_MS  = constrain(prefs.getInt("pulse", 1000), 100, 30000);
  POLL_MS           = constrain(prefs.getInt("poll", 3000), 1000, 10000);
  USE_BUSY_INPUT    = prefs.getBool("busy", false);
  USE_READY_INPUT   = prefs.getBool("ready", false);
  sitePulseMs       = DEFAULT_PULSE_MS;
  configured        = BAY_ID > 0 && WIFI_SSID.length() > 0;
}

void printInfo() {
  JsonDocument d;
  d["fw"] = FW_VERSION; d["device"] = "GES-AIO"; d["configured"] = configured;
  d["bay"] = BAY_ID; d["title"] = SITE_TITLE; d["relays"] = RELAY_COUNT;
  d["pulse"] = DEFAULT_PULSE_MS; d["poll"] = POLL_MS; d["busy"] = USE_BUSY_INPUT; d["ready"] = USE_READY_INPUT;
  d["machine_busy"] = busyState; d["machine_ready"] = readyState;
  d["ssid"] = WIFI_SSID; d["wifi"] = WiFi.status() == WL_CONNECTED;
  d["ip"] = WiFi.localIP().toString(); d["has_key"] = DEVICE_KEY.length() > 0;
  Serial.print("INFO ");
  serializeJson(d, Serial);
  Serial.println();
}

void applyConfig(const String& json) {
  JsonDocument d;
  if (deserializeJson(d, json)) { Serial.println("CFG ERROR bad json"); return; }
  int bay = d["bay"] | 0;
  String ssid = d["ssid"] | "";
  if (bay < 1 || !ssid.length()) { Serial.println("CFG ERROR bay and ssid required"); return; }
  prefs.putString("ssid", ssid);
  prefs.putString("pass", d["pass"] | "");
  prefs.putString("title", String(d["title"] | "GES CODE CONTROLLER").substring(0, 20));
  prefs.putString("key", d["key"] | "");
  if (d["url"].is<const char*>()) prefs.putString("url", d["url"].as<String>());
  if (d["anon"].is<const char*>()) prefs.putString("anon", d["anon"].as<String>());
  prefs.putInt("bay", bay);
  prefs.putInt("relays", constrain((int)(d["relays"] | 4), 1, 16));
  prefs.putInt("pulse", constrain((int)(d["pulse"] | 1000), 100, 30000));
  prefs.putInt("poll", constrain((int)(d["poll"] | 3000), 1000, 10000));
  prefs.putBool("busy", d["busy"] | false);
  prefs.putBool("ready", d["ready"] | false);
  prefs.putString("lastFired", "");
  Serial.println("CFG OK");
  Serial.flush();
  delay(500);
  ESP.restart();
}

void handleSerialLine(String line) {
  line.trim();
  if (!line.length()) return;
  if (line == "PING") { Serial.println("PONG GES-AIO " FW_VERSION); return; }
  if (line == "INFO") { printInfo(); return; }
  if (line == "RESET") { prefs.clear(); Serial.println("RESET OK"); Serial.flush(); delay(300); ESP.restart(); return; }
  if (line.startsWith("CFG ")) { applyConfig(line.substring(4)); return; }
  if (!configured) { Serial.println("NOT CONFIGURED - use the app Device setup"); return; }
  Serial.printf("[TEST] Code typed: %s\n", line.c_str());
  handleScan(line);
}

// ---------------- setup / loop ----------------
void setup() {
  for (int i = 0; i < 16; i++) {          // all relays OFF first thing
    pinMode(RELAY_PINS[i], OUTPUT);
    relayWrite(i, false);
  }
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  Wire.begin(LCD_SDA, LCD_SCL);
  lcd.init();
  lcd.backlight();
  lcdLines(center("GES CODE CONTROLLER"), "", center(SITE_TITLE), center("Starting..."));

  Scanner.begin(SCANNER_BAUD, SERIAL_8N1, SCANNER_RX, SCANNER_TX);
  pinMode(BUSY_PIN, INPUT_PULLUP);
  pinMode(READY_PIN, INPUT_PULLUP);

  prefs.begin("ges", false);
  loadConfig();
  lastFiredId = prefs.getString("lastFired", "");
  Serial.println("GES-AIO " FW_VERSION " READY");

  esp_task_wdt_config_t wdt = { .timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (!configured) {
    lcdLines(center("GES CODE CONTROLLER"), center("NOT SET UP"), center("Use the app:"), center("Sites > Device setup"));
    return;
  }
  ensureWiFi();
  Serial.printf("GES all-in-one - Bay %d, %d relays\n", BAY_ID, RELAY_COUNT);
}

void loop() {
  esp_task_wdt_reset();

  // Commands / typed test codes from USB serial
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') { if (serialBuf.length()) { handleSerialLine(serialBuf); serialBuf = ""; } }
    else if (serialBuf.length() < 2048) serialBuf += c;
  }
  if (!configured) { delay(10); return; }

  // QR scanner (line ending, or a 150 ms gap, ends a scan)
  while (Scanner.available()) {
    char c = Scanner.read();
    lastByte = millis();
    if (c == '\r' || c == '\n') { if (scanBuf.length()) { handleScan(scanBuf); scanBuf = ""; } }
    else if (scanBuf.length() < 64) scanBuf += c;
  }
  if (scanBuf.length() && millis() - lastByte > 150) { handleScan(scanBuf); scanBuf = ""; }

  if (WiFi.status() == WL_CONNECTED && millis() - lastPoll >= POLL_MS) { lastPoll = millis(); pollBay(); }
  handleMachineInputs();

  if (showUntil && millis() > showUntil) { showUntil = 0; showIdle(); }
  if (resetAt && millis() > resetAt) { resetAt = 0; resetBayIdle(); }
  if (WiFi.status() != WL_CONNECTED) ensureWiFi();
  delay(10);
}
