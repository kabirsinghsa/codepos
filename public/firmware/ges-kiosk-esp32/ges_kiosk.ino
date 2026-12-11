/*
  GES Code Controller - SCANNER BOX firmware (two-box setup, box at the pay point)
  -------------------------------------------------------------------------------
  Same firmware for every site. Flash and set up from the app: Sites -> Device setup
  -> "Scanner box" (Chrome or Edge on a laptop).

  Board: ESP32-DEV (classic ESP32, CP2102 or CH340 USB)
    QR scanner (GM65 / MOD-142, TTL):  scanner TX -> GPIO 16, scanner RX -> GPIO 17, 5 V, GND (9600 baud)
    LCD 20x4 I2C (0x27):              SDA -> GPIO 21, SCL -> GPIO 22, 5 V, GND
    Keypad 4x4 (optional):            R1-R4 -> GPIO 13, 14, 27, 26   C1-C4 -> GPIO 25, 33, 32, 23
                                      (3x4 keypad: leave C4 / GPIO 23 empty)  # = OK, * = clear
  No relays here - the relay box at the machine switches the PLC inputs.

  - Shows the machine state that the relay box reports: WASHING / MACHINE NOT READY /
    MACHINE OFFLINE / Scan your QR code.
  - Refuses scans while the machine is busy or not ready (the code is NOT used).
  - Sends the code to GES Code Controller. The server marks the bay "washing" with
    the programme + vehicle option relays, and the relay box fires them.

  Serial commands (115200): PING | INFO | CFG {json} | RESET | or type a 6-digit code to test
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <esp_task_wdt.h>
#include <time.h>

#define FW_VERSION "1.3.0"
#define SCAN_RX 16
#define SCAN_TX 17
#define LCD_SDA 21
#define LCD_SCL 22
#define LCD_ADDR 0x27
#define RESULT_SHOW_MS 6000
#define STALE_SECONDS 90

const char* DEFAULT_URL  = "https://kksegdssydjfngyztwod.supabase.co";
const char* DEFAULT_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtrc2VnZHNzeWRqZm5neXp0d29kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA4NzY3ODIsImV4cCI6MjEwNjQ1Mjc4Mn0.5Pot_L3GdYFEKX0l8kv1tMlS7qBj_NpRb_LTuCar__o";

String WIFI_SSID, WIFI_PASSWORD, SUPABASE_URL, SUPABASE_ANON_KEY, SITE_TITLE;
int BAY_ID = 0;
bool USE_BUSY = false, USE_READY = false, configured = false;
bool USE_QR = true, USE_KEYPAD = true;   // chosen in the app: QR scanner, keypad or both
unsigned long POLL_MS = 3000;

Preferences prefs;
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
HardwareSerial Scanner(2);

String scanBuf, serialBuf, lastCode, shownKey;
unsigned long lastCodeAt = 0, showUntil = 0, lastPoll = 0, resetAt = 0, wifiRetryAt = 0;
bool machineBusy = false, machineReady = false, machineOnline = false, haveState = false;
unsigned long completeUntil = 0;   // shows WASH COMPLETE after BUSY turns off

// ---------------- LCD ----------------
String center(String t) {
  if (t.length() > 20) t = t.substring(0, 20);
  String out;
  for (int i = 0; i < (20 - (int)t.length()) / 2; i++) out += ' ';
  return out + t;
}

void lcdLines(const String& l1, const String& l2 = "", const String& l3 = "", const String& l4 = "") {
  lcd.clear();
  String lines[4] = { l1, l2, l3, l4 };
  for (int i = 0; i < 4; i++) { lcd.setCursor(0, i); lcd.print(lines[i].substring(0, 20)); }
}

// which idle screen applies now
String idleKey() {
  if (WiFi.status() != WL_CONNECTED) return "nowifi";
  if (USE_BUSY || USE_READY) {
    if (!haveState || !machineOnline) return "offline";
    if (USE_BUSY && machineBusy) return "busy";
    if (completeUntil && millis() < completeUntil) return "complete";
    if (USE_READY && !machineReady) return "notready";
  }
  return "scan";
}

void showIdle(bool force = false) {
  String k = idleKey();
  if (!force && k == shownKey) return;
  shownKey = k;
  if (k == "nowifi") lcdLines(center(SITE_TITLE), "", center("No WiFi"), center("Reconnecting..."));
  else if (k == "offline") lcdLines(center(SITE_TITLE), "", center("MACHINE OFFLINE"), center("Call the attendant"));
  else if (k == "busy") lcdLines(center(SITE_TITLE), "", center("WASHING"), center("Please wait"));
  else if (k == "complete") lcdLines(center(SITE_TITLE), "", center("WASH COMPLETE"), center("Please drive out"));
  else if (k == "notready") lcdLines(center(SITE_TITLE), "", center("DRIVE IN"), center("Position your vehicle"));
  else {
    // car in position (READY on) or no READY signal used: ask for the code
    String hint = (USE_QR && USE_KEYPAD) ? "Scan QR or type code" : (USE_KEYPAD ? "Type code, press #" : "Scan your QR code");
    if (USE_READY) lcdLines(center(SITE_TITLE), "", center("IN POSITION"), center(hint));
    else if (USE_QR && USE_KEYPAD) lcdLines(center(SITE_TITLE), "", center("Scan QR or type code"), center("then press #"));
    else if (USE_KEYPAD) lcdLines(center(SITE_TITLE), "", center("Type your wash code"), center("then press #"));
    else lcdLines(center(SITE_TITLE), "", center("Scan your QR code"), center("under the scanner"));
  }
}

void showMessage(const String& title, const String& msg) {
  String l[3] = { "", "", "" };
  String words = msg + " ", cur;
  int line = 0;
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
  shownKey = "";
}

// ---------------- network ----------------
void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED || millis() < wifiRetryAt) return;
  Serial.println("[WIFI] Connecting...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
}

bool waitWiFi(unsigned long ms) {
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < ms) { esp_task_wdt_reset(); delay(100); }
  return WiFi.status() == WL_CONNECTED;
}

int postJson(const String& path, const String& body, String& resp) {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(10000);
  if (!http.begin(client, SUPABASE_URL + path)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.POST(body);
  resp = http.getString();
  http.end();
  return code;
}

// seconds since a Postgres timestamp like 2026-12-04T10:15:30.123+00:00 (needs NTP time)
long ageSeconds(const char* ts) {
  if (!ts || !*ts) return 999999;
  time_t now = time(nullptr);
  if (now < 1700000000) return 0;   // clock not set yet - trust the value
  int Y, M, D, h, m, s;
  if (sscanf(ts, "%d-%d-%dT%d:%d:%d", &Y, &M, &D, &h, &m, &s) != 6) return 999999;
  struct tm t = {};
  t.tm_year = Y - 1900; t.tm_mon = M - 1; t.tm_mday = D; t.tm_hour = h; t.tm_min = m; t.tm_sec = s;
  time_t then = mktime(&t);          // TZ is UTC (set in setup)
  return (long)(now - then);
}

void pollMachine() {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(5000);
  String url = SUPABASE_URL + "/rest/v1/wash_bay_status?select=machine_busy,machine_ready,busy_updated_at,ready_updated_at&id=eq." + BAY_ID;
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
  bool wasBusy = machineBusy && haveState;
  machineBusy = doc[0]["machine_busy"] | false;
  if (wasBusy && !machineBusy) completeUntil = millis() + 20000;   // wash finished -> "Please drive out"
  if (machineBusy) completeUntil = 0;
  machineReady = doc[0]["machine_ready"] | false;
  long age = ageSeconds(USE_READY ? (doc[0]["ready_updated_at"] | "") : (doc[0]["busy_updated_at"] | ""));
  machineOnline = age <= STALE_SECONDS;
  haveState = true;
}

void resetBayIdle() {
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
    showMessage("WASH STARTING", wash + " - please drive in slowly");
    showUntil = millis() + 10000;
    machineBusy = true;              // until the relay box reports otherwise
    resetAt = millis() + 15000;      // gives the relay box time to fire
    return;
  }
  if (doc["not_ready"] | false) { showMessage("NOT READY", doc["error"] | "Machine not ready. Your code was NOT used."); return; }
  if (doc["busy"] | false) {
    int wait = doc["wait_seconds"] | 0;
    String m = "Machine busy. Your code was NOT used.";
    if (wait >= 90) m += String(" Wait about ") + String((wait + 59) / 60) + " min";
    else if (wait > 0) m += String(" Wait ") + String(wait) + " sec";
    showMessage("PLEASE WAIT", m);
    return;
  }
  showMessage("NOT ACCEPTED", doc["error"] | "Code not valid");
}

void handleScan(String raw) {
  raw.trim();
  String code;
  for (size_t i = 0; i < raw.length(); i++) if (isDigit(raw[i])) code += raw[i];
  if (code.length() != 6) { showMessage("NOT A WASH CODE", "Please scan the QR on your wash slip."); return; }
  if (code == lastCode && millis() - lastCodeAt < 8000) return;   // ignore double reads
  lastCode = code; lastCodeAt = millis();
  if (!configured) { showMessage("NOT SET UP", "Use the app Device setup."); return; }
  if (WiFi.status() != WL_CONNECTED && !waitWiFi(8000)) { showMessage("OFFLINE", "No internet. Please call the attendant."); return; }
  if (USE_BUSY || USE_READY) {
    pollMachine();   // fresh state before deciding
    if (!machineOnline) { showMessage("MACHINE OFFLINE", "Please call the attendant. Your code was NOT used."); return; }
    if (USE_BUSY && machineBusy) { showMessage("WASHING", "Machine busy washing. Please wait. Your code was NOT used."); return; }
    if (USE_READY && !machineReady) { showMessage("DRIVE IN", "Position your vehicle first. Your code was NOT used."); return; }
  }
  validateCode(code);
}


// ---------------- keypad (type the 6-digit code) ----------------
const int KP_ROWS[4] = { 13, 14, 27, 26 };
const int KP_COLS[4] = { 25, 33, 32, 23 };
const char KP_MAP[4][4] = { { '1', '2', '3', 'A' }, { '4', '5', '6', 'B' }, { '7', '8', '9', 'C' }, { '*', '0', '#', 'D' } };
String keyBuf;
char lastKey = 0;
unsigned long lastKeyAt = 0, keyScanAt = 0;

void keypadBegin() {
  if (!USE_KEYPAD) return;
  for (int r = 0; r < 4; r++) { pinMode(KP_ROWS[r], OUTPUT); digitalWrite(KP_ROWS[r], HIGH); }
  for (int c = 0; c < 4; c++) pinMode(KP_COLS[c], INPUT_PULLUP);
}

char keypadRead() {
  char found = 0;
  for (int r = 0; r < 4 && !found; r++) {
    digitalWrite(KP_ROWS[r], LOW);
    delayMicroseconds(30);
    for (int c = 0; c < 4; c++) if (digitalRead(KP_COLS[c]) == LOW) { found = KP_MAP[r][c]; break; }
    digitalWrite(KP_ROWS[r], HIGH);
  }
  return found;
}

void showKeyEntry() {
  String stars = keyBuf;
  while (stars.length() < 6) stars += '_';
  lcdLines(center(SITE_TITLE), center("Type wash code"), center(stars), center("#=OK  *=Clear"));
  showUntil = millis() + 20000;   // clears itself after 20 s without a key
  shownKey = "";
}

void handleKeypad() {
  if (!USE_KEYPAD) return;
  if (millis() - keyScanAt < 20) return;
  keyScanAt = millis();
  char k = keypadRead();
  if (k == lastKey) return;                 // only act on a new press
  lastKey = k;
  if (!k || millis() - lastKeyAt < 60) return;
  lastKeyAt = millis();
  if (k >= '0' && k <= '9') {
    if (USE_READY && haveState && machineOnline && !machineBusy && !machineReady) { showMessage("DRIVE IN", "Position your vehicle first, then enter your code."); return; }
    if (keyBuf.length() < 6) keyBuf += k;
    showKeyEntry();
  }
  else if (k == '*' || k == 'D') { if (k == 'D' && keyBuf.length()) keyBuf.remove(keyBuf.length() - 1); else keyBuf = ""; showKeyEntry(); }
  else if (k == '#') {
    if (keyBuf.length() != 6) { showKeyEntry(); return; }
    String code = keyBuf; keyBuf = "";
    lastCode = "";                          // a typed code is always checked
    handleScan(code);
  }
}

// ---------------- settings from the app ----------------
void loadConfig() {
  WIFI_SSID = prefs.getString("ssid", "");
  WIFI_PASSWORD = prefs.getString("pass", "");
  SUPABASE_URL = prefs.getString("url", DEFAULT_URL);
  SUPABASE_ANON_KEY = prefs.getString("anon", DEFAULT_ANON);
  SITE_TITLE = prefs.getString("title", "GES Car Wash");
  BAY_ID = prefs.getInt("bay", 0);
  POLL_MS = constrain(prefs.getInt("poll", 3000), 1000, 10000);
  USE_BUSY = prefs.getBool("busy", false);
  USE_READY = prefs.getBool("ready", false);
  String inp = prefs.getString("input", "both");
  USE_QR = inp != "keypad";
  USE_KEYPAD = inp != "qr";
  configured = BAY_ID > 0 && WIFI_SSID.length() > 0;
}

void printInfo() {
  JsonDocument d;
  d["fw"] = FW_VERSION; d["device"] = "GES-KIOSK"; d["board"] = "ESP32"; d["configured"] = configured;
  d["bay"] = BAY_ID; d["title"] = SITE_TITLE; d["poll"] = POLL_MS; d["busy"] = USE_BUSY; d["ready"] = USE_READY;
  d["input"] = USE_QR && USE_KEYPAD ? "both" : (USE_KEYPAD ? "keypad" : "qr");
  d["machine_online"] = machineOnline; d["machine_busy"] = machineBusy; d["machine_ready"] = machineReady;
  d["ssid"] = WIFI_SSID; d["wifi"] = WiFi.status() == WL_CONNECTED; d["rssi"] = WiFi.RSSI(); d["ip"] = WiFi.localIP().toString();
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
  if (d["url"].is<const char*>()) prefs.putString("url", d["url"].as<String>());
  if (d["anon"].is<const char*>()) prefs.putString("anon", d["anon"].as<String>());
  prefs.putString("title", d["title"] | "GES Car Wash");
  prefs.putInt("bay", bay);
  prefs.putInt("poll", constrain((int)(d["poll"] | 3000), 1000, 10000));
  prefs.putBool("busy", d["busy"] | false);
  prefs.putBool("ready", d["ready"] | false);
  { String inp = d["input"] | "both"; if (inp != "qr" && inp != "keypad") inp = "both"; prefs.putString("input", inp); }
  Serial.println("CFG OK"); Serial.flush(); delay(500);
  ESP.restart();
}

void handleSerialLine(String line) {
  line.trim();
  if (!line.length()) return;
  if (line == "PING") { Serial.println("PONG GES-KIOSK " FW_VERSION); return; }
  if (line == "INFO") { printInfo(); return; }
  if (line == "RESET") { prefs.clear(); Serial.println("RESET OK"); Serial.flush(); delay(300); ESP.restart(); return; }
  if (line.startsWith("CFG ")) { applyConfig(line.substring(4)); return; }
  if (line.length() == 6) { handleScan(line); return; }
  Serial.println("Commands: PING | INFO | CFG {json} | RESET | 6-digit code");
}

void setup() {
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  prefs.begin("ges", false);
  loadConfig();
  Wire.begin(LCD_SDA, LCD_SCL);
  lcd.init(); lcd.backlight();
  Scanner.begin(9600, SERIAL_8N1, SCAN_RX, SCAN_TX);
  keypadBegin();
  esp_task_wdt_config_t wdt = { .timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);
  setenv("TZ", "UTC0", 1); tzset();
  Serial.println("GES-KIOSK " FW_VERSION " READY");
  if (!configured) { lcdLines(center("GES Code Controller"), "", center("NOT SET UP"), center("Use app Device setup")); Serial.println("NOT CONFIGURED - use the app Device setup"); return; }
  lcdLines(center(SITE_TITLE), "", center("Connecting WiFi..."));
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
  if (waitWiFi(15000)) configTime(0, 0, "pool.ntp.org", "time.google.com");
  showIdle(true);
}

void loop() {
  esp_task_wdt_reset();
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') { if (serialBuf.length()) { handleSerialLine(serialBuf); serialBuf = ""; } }
    else if (serialBuf.length() < 2048) serialBuf += c;
  }
  handleKeypad();
  while (Scanner.available()) {
    char c = Scanner.read();
    if (!USE_QR) continue;
    if (c == '\r' || c == '\n') { if (scanBuf.length()) { handleScan(scanBuf); scanBuf = ""; } }
    else if (scanBuf.length() < 64) scanBuf += c;
  }
  if (!configured) { delay(10); return; }
  ensureWiFi();
  static bool ntpStarted = false;
  if (!ntpStarted && WiFi.status() == WL_CONNECTED) { configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true; }
  if (resetAt && millis() > resetAt) { resetAt = 0; if (WiFi.status() == WL_CONNECTED) resetBayIdle(); }
  // machine state for the idle screen (Drive in / In position / Washing) at the poll interval, min 3 s
  if ((USE_BUSY || USE_READY) && WiFi.status() == WL_CONNECTED && millis() - lastPoll >= max(POLL_MS, 3000UL)) { lastPoll = millis(); pollMachine(); }
  if (showUntil && millis() > showUntil) { showUntil = 0; keyBuf = ""; showIdle(true); }
  if (!showUntil) showIdle();
  delay(10);
}
