/*
  GES Code Controller - HIGH-PRESSURE WASHER bay (one ESP32-DEV)
  ---------------------------------------------------------------
  Flash and set up from the app: HP Washers -> Device setup (Chrome or Edge on a laptop).

  How it works
    - Customer uses a code (keypad, QR scanner or phone). The wash time bought starts at once
      and the clock never pauses.
    - While time is left: gun pressed -> pump contactor ON, gun released -> pump OFF.
    - Low water (float) or safety switch -> pump OFF and a new code is not accepted.
    - Time up -> pump locked OFF, "WASH COMPLETE".

  Board: ESP32-DEV, 38 pin
    LCD 20x4 I2C:      SDA GPIO 21, SCL GPIO 22, VCC 5 V
    Keypad 4x4:        R1-R4 GPIO 13, 14, 27, 26   C1-C4 GPIO 25, 33, 32, 23
    QR scanner (TTL):  scanner TX -> GPIO 16, scanner RX -> GPIO 17 (9600 baud)
    Contactor relay:   GPIO 4 (relay board, active LOW) -> switches the contactor coil
    Gun relay KG contact 21-24:     GPIO 18 / GND
    Safety relay KS contact 21-24:  GPIO 19 / GND
    Float relay KF contact 21-24:   GPIO 5 / GND
  24 V AC control: float, safety switch and gun each drive a 24 V AC 2-pole relay. Contact 11-14
  of KF/KS is in series with the contactor coil (with E-stop and overload), so the pump stops even
  if this board fails. Full drawing: app -> HP Washers -> Wiring.

  Serial (115200): PING | INFO | CFG {json} | RESET | 6-digit code to test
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

#define FW_VERSION "1.0.0"
#define LCD_SDA 21
#define LCD_SCL 22
#define LCD_ADDR 0x27
#define SCAN_RX 16
#define SCAN_TX 17
#define PIN_CONTACTOR 4
#define PIN_GUN 18
#define PIN_SAFETY 19
#define PIN_FLOAT 5
#define RELAY_ACTIVE_LOW true
#define DEBOUNCE_MS 150
#define COMPLETE_SHOW_MS 15000

const int  KP_ROWS[4] = { 13, 14, 27, 26 };
const int  KP_COLS[4] = { 25, 33, 32, 23 };
const char KP_MAP[4][4] = { { '1', '2', '3', 'A' }, { '4', '5', '6', 'B' }, { '7', '8', '9', 'C' }, { '*', '0', '#', 'D' } };

const char* DEFAULT_URL  = "https://kksegdssydjfngyztwod.supabase.co";
const char* DEFAULT_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtrc2VnZHNzeWRqZm5neXp0d29kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA4NzY3ODIsImV4cCI6MjEwNjQ1Mjc4Mn0.5Pot_L3GdYFEKX0l8kv1tMlS7qBj_NpRb_LTuCar__o";

String WIFI_SSID, WIFI_PASSWORD, DEVICE_KEY, SUPABASE_URL, SUPABASE_ANON_KEY, SITE_TITLE;
int  BAY_ID = 0;
unsigned long POLL_MS = 3000, MIN_OFF_MS = 2000;
bool GUN_CLOSED_ON_PRESS = true, FLOAT_CLOSED_WHEN_OK = true, USE_SAFETY = false, SAFETY_CLOSED_WHEN_OK = true;
bool USE_QR = true, USE_KEYPAD = true, configured = false;

Preferences prefs;
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
HardwareSerial Scanner(2);

// ---- session (loop owns these; the network task only reads them) ----
volatile bool sessionActive = false;
unsigned long sessionEndMs = 0, completeUntil = 0, msgUntil = 0;
String sessionName, lastFiredId;
bool resumeChecked = false;

// ---- inputs (debounced) ----
struct Input { int pin; bool raw, stable; unsigned long changedAt; };
Input gunIn = { PIN_GUN, false, false, 0 }, safetyIn = { PIN_SAFETY, false, false, 0 }, floatIn = { PIN_FLOAT, false, false, 0 };
volatile bool gunPressed = false, waterOk = true, safetyOk = true;

// ---- pump ----
volatile bool pumpOn = false;
unsigned long pumpOffAt = 0;

// ---- reporting ----
bool sentBusy = false, sentReady = false, everSent = false;
unsigned long lastReport = 0, lastPoll = 0, wifiRetryAt = 0;

String serialBuf, scanBuf, keyBuf, lastScan, shown[4];
unsigned long lastScanAt = 0;

// ---- hand-over between the loop (pump, LCD, keys) and the network task (all HTTP) ----
// The pump is controlled only by loop(), which never waits for the internet.
volatile bool codeRequest = false, resultReady = false, startReady = false, idleResetWanted = false, reportWanted = false;
String reqCode;                                   // loop -> net
String resTitle, resMsg;                          // net -> loop (message to show)
String startId, startName; long startSecs = 0;   // net -> loop (start a wash)

// ---------------- helpers ----------------
void contactor(bool on) {
  digitalWrite(PIN_CONTACTOR, (on ^ RELAY_ACTIVE_LOW) ? HIGH : LOW);
  if (pumpOn && !on) pumpOffAt = millis();
  if (pumpOn != on) Serial.printf("[PUMP] %s\n", on ? "ON" : "OFF");
  pumpOn = on;
}

String center(String t) {
  if (t.length() > 20) t = t.substring(0, 20);
  String out;
  for (int i = 0; i < (20 - (int)t.length()) / 2; i++) out += ' ';
  out += t;
  while (out.length() < 20) out += ' ';
  return out;
}

// writes only lines that changed, so the countdown doesn't flicker
void lcdLines(const String& a, const String& b = "", const String& c = "", const String& d = "") {
  String l[4] = { a, b, c, d };
  for (int i = 0; i < 4; i++) {
    String t = l[i].substring(0, 20);
    while (t.length() < 20) t += ' ';
    if (t != shown[i]) { lcd.setCursor(0, i); lcd.print(t); shown[i] = t; }
  }
}

void showMessage(const String& title, const String& msg, unsigned long ms = 6000) {
  String l[3] = { "", "", "" }, words = msg + " ", cur;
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
  msgUntil = millis() + ms;
}

String mmss(long s) {
  if (s < 0) s = 0;
  char b[8]; snprintf(b, sizeof b, "%ld:%02ld", s / 60, s % 60);
  return String(b);
}

// "2026-12-17T09:31:00.123456+00:00" -> epoch seconds (UTC)
time_t parseIso(const String& s) {
  if (s.length() < 19) return 0;
  struct tm t = {};
  t.tm_year = s.substring(0, 4).toInt() - 1900; t.tm_mon = s.substring(5, 7).toInt() - 1; t.tm_mday = s.substring(8, 10).toInt();
  t.tm_hour = s.substring(11, 13).toInt(); t.tm_min = s.substring(14, 16).toInt(); t.tm_sec = s.substring(17, 19).toInt();
  time_t e = mktime(&t);   // TZ is UTC (set in setup)
  int z = s.lastIndexOf('+'), m = s.lastIndexOf('-');
  int sign = 0, pos = -1;
  if (z > 18) { sign = 1; pos = z; } else if (m > 18) { sign = -1; pos = m; }
  if (pos > 0) e -= sign * (s.substring(pos + 1, pos + 3).toInt() * 3600 + s.substring(pos + 4, pos + 6).toInt() * 60);
  return e;
}
bool clockOk() { return time(nullptr) > 1700000000; }

// ---------------- network ----------------
void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED || millis() < wifiRetryAt) return;
  Serial.println("[WIFI] Connecting...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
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

void resetBayIdle() { String r; postJson("/rest/v1/rpc/reset_bay_idle", String("{\"p_bay_id\":") + BAY_ID + "}", r); }

bool reportState() {
  bool busy = sessionActive, ready = waterOk && safetyOk;
  String resp, body = String("{\"p_bay\":") + BAY_ID + ",\"p_key\":\"" + DEVICE_KEY + "\",\"p_busy\":" + (busy ? "true" : "false") + ",\"p_ready\":" + (ready ? "true" : "false") + "}";
  int code = postJson("/rest/v1/rpc/report_bay_state", body, resp);
  Serial.printf("[STATE] in_use=%d water_ok=%d -> HTTP %d %s\n", busy, ready, code, resp.c_str());
  if (code == 200 && resp.indexOf("true") >= 0) { sentBusy = busy; sentReady = ready; everSent = true; return true; }
  return false;
}


// ---------------- session ----------------
void startSession(const String& name, long seconds) {
  if (seconds < 10) seconds = 10;
  if (seconds > 7200) seconds = 7200;
  sessionActive = true;
  sessionName = name.length() ? name : String("Wash");
  sessionEndMs = millis() + (unsigned long)seconds * 1000UL;
  completeUntil = 0; msgUntil = 0; keyBuf = "";
  Serial.printf("[WASH] %s for %ld s\n", sessionName.c_str(), seconds);
  reportWanted = true;
}

void endSession() {
  sessionActive = false;
  contactor(false);
  completeUntil = millis() + COMPLETE_SHOW_MS;
  Serial.println("[WASH] Time up");
  reportWanted = true;
  idleResetWanted = true;
}

// network task -> loop: ask for a wash to start (the network task marks it as fired first)
void requestStart(const String& washId, const String& name, long seconds) {
  if (washId.length()) { lastFiredId = washId; prefs.putString("lastFired", washId); }
  startName = name; startSecs = seconds; startId = washId;
  startReady = true;
}
void requestMessage(const String& title, const String& msg) { resTitle = title; resMsg = msg; resultReady = true; }

// washes started another way (customer phone, dashboard) + resume after a restart
void pollBay() {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(5000);
  String url = SUPABASE_URL + "/rest/v1/wash_bay_status?select=status,current_code,current_wash_name,last_started_at,locked_until&id=eq." + BAY_ID;
  if (!http.begin(client, url)) return;
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  int code = http.GET();
  if (code != 200) { Serial.printf("[POLL] HTTP %d\n", code); http.end(); return; }
  String body = http.getString();
  http.end();
  JsonDocument doc;
  if (deserializeJson(doc, body) || !doc.is<JsonArray>() || doc.size() == 0) { Serial.println("[POLL] No bay row - check bay number"); return; }
  String status = doc[0]["status"] | "";
  String washId = doc[0]["current_code"] | "";
  String name = doc[0]["current_wash_name"] | "Wash";
  time_t started = parseIso(doc[0]["last_started_at"] | ""), until = parseIso(doc[0]["locked_until"] | "");
  bool first = !resumeChecked;
  resumeChecked = true;
  if (status != "washing" || !washId.length() || sessionActive || startReady) return;
  if (washId == lastFiredId) {
    // same wash we already ran: after a restart, carry on with the time that is left
    if (first && clockOk() && until > time(nullptr)) {
      Serial.println("[WASH] Resuming after restart");
      startId = ""; startName = name; startSecs = (long)(until - time(nullptr)); startReady = true;
    }
    return;
  }
  long seconds = (until > started && started > 0) ? (long)(until - started) : 300;
  // a phone start that is already older than its time (box was offline) must not run
  if (clockOk() && until > 0 && until <= time(nullptr)) { lastFiredId = washId; prefs.putString("lastFired", washId); return; }
  if (clockOk() && started > 0 && time(nullptr) > started) seconds -= (long)(time(nullptr) - started);
  requestStart(washId, name, seconds);
}

void validateCode(const String& code) {   // runs in the network task
  String resp;
  int status = postJson("/functions/v1/validate-code", String("{\"code\":\"") + code + "\",\"site_id\":" + BAY_ID + "}", resp);
  Serial.printf("[CODE] %s -> HTTP %d %s\n", code.c_str(), status, resp.c_str());
  if (status < 0) { requestMessage("ERROR", "Could not reach server. Please try again."); return; }
  JsonDocument doc;
  if (deserializeJson(doc, resp)) { requestMessage("ERROR", "Server error. Please try again."); return; }
  if (doc["valid"] | false) {
    requestStart(doc["wash_id"] | "", doc["wash_name"] | "Wash", doc["duration_seconds"] | 300);
    return;
  }
  if (doc["not_ready"] | false) { requestMessage("NO WATER", doc["error"] | "Please try again shortly. Your code was NOT used."); return; }
  if (doc["busy"] | false) { requestMessage("PLEASE WAIT", doc["error"] | "Washer in use. Your code was NOT used."); return; }
  requestMessage("NOT ACCEPTED", doc["error"] | "Code not valid");
}

void handleCode(String raw) {
  String code;
  for (size_t i = 0; i < raw.length(); i++) if (isDigit(raw[i])) code += raw[i];
  if (code.length() != 6) { showMessage("NOT A WASH CODE", "Wash codes have 6 digits."); return; }
  if (!configured) { showMessage("NOT SET UP", "Use the app Device setup."); return; }
  if (sessionActive) { showMessage("WASH RUNNING", "Finish this wash first. Your code was NOT used.", 4000); return; }
  if (!safetyOk) { showMessage("OUT OF ORDER", "Safety stop. Please call the attendant. Your code was NOT used."); return; }
  if (!waterOk) { showMessage("NO WATER", "Please try again shortly. Your code was NOT used."); return; }
  if (WiFi.status() != WL_CONNECTED) { showMessage("OFFLINE", "No internet. Please call the attendant."); return; }
  if (codeRequest || startReady) return;   // already checking one
  reqCode = code; reportWanted = true; codeRequest = true;
  lcdLines(center(SITE_TITLE), "", center("Checking code"), center(code));
  msgUntil = millis() + 15000;   // replaced by the answer
}

// ---------------- inputs ----------------
bool readInput(Input& in) {
  bool r = digitalRead(in.pin) == LOW;   // LOW = switch / opto closed
  if (r != in.raw) { in.raw = r; in.changedAt = millis(); }
  if (millis() - in.changedAt >= DEBOUNCE_MS) in.stable = in.raw;
  return in.stable;
}

void handleInputs() {
  bool gunClosed = readInput(gunIn), floatClosed = readInput(floatIn), safetyClosed = readInput(safetyIn);
  gunPressed = GUN_CLOSED_ON_PRESS ? gunClosed : !gunClosed;
  waterOk = FLOAT_CLOSED_WHEN_OK ? floatClosed : !floatClosed;
  safetyOk = !USE_SAFETY || (SAFETY_CLOSED_WHEN_OK ? safetyClosed : !safetyClosed);
}

void handlePump() {
  if (sessionActive && (long)(millis() - sessionEndMs) >= 0) endSession();
  bool want = sessionActive && gunPressed && waterOk && safetyOk;
  if (!want) { if (pumpOn) contactor(false); return; }
  if (!pumpOn && millis() - pumpOffAt >= MIN_OFF_MS) contactor(true);   // short rest stops contactor chatter
}

// ---------------- keypad + scanner ----------------
char lastKey = 0, candKey = 0;
unsigned long keyScanAt = 0;
char keypadRead() {
  char found = 0;
  for (int r = 0; r < 4 && !found; r++) {
    digitalWrite(KP_ROWS[r], LOW);
    delayMicroseconds(40);
    for (int c = 0; c < 4; c++) if (digitalRead(KP_COLS[c]) == LOW) { found = KP_MAP[r][c]; break; }
    digitalWrite(KP_ROWS[r], HIGH);
  }
  return found;
}

void showKeyEntry() {
  String stars = keyBuf;
  while (stars.length() < 6) stars += '_';
  lcdLines(center(SITE_TITLE), center("Type wash code"), center(stars), center("#=OK  *=Clear"));
  msgUntil = millis() + 20000;
}

void handleKeypad() {
  if (!USE_KEYPAD || millis() - keyScanAt < 20) return;
  keyScanAt = millis();
  char k = keypadRead();
  if (k != candKey) { candKey = k; return; }
  if (k == lastKey) return;
  lastKey = k;
  if (!k) return;
  if (sessionActive) return;   // keys do nothing during a wash
  if (k >= '0' && k <= '9') {
    if (!waterOk) { showMessage("NO WATER", "Please wait for the tank to fill."); return; }
    if (keyBuf.length() < 6) keyBuf += k;
    showKeyEntry();
  } else if (k == '*') { keyBuf = ""; showKeyEntry(); }
  else if (k == 'D') { if (keyBuf.length()) keyBuf.remove(keyBuf.length() - 1); showKeyEntry(); }
  else if (k == '#') {
    if (keyBuf.length() != 6) { showKeyEntry(); return; }
    String code = keyBuf; keyBuf = "";
    handleCode(code);
  }
}

void handleScanner() {
  if (!USE_QR) return;
  while (Scanner.available()) {
    char c = Scanner.read();
    if (c == '\r' || c == '\n') {
      if (scanBuf.length()) {
        String raw = scanBuf; scanBuf = "";
        if (raw == lastScan && millis() - lastScanAt < 8000) continue;   // double read
        lastScan = raw; lastScanAt = millis();
        handleCode(raw);
      }
    } else if (scanBuf.length() < 128) scanBuf += c;
  }
}

// ---------------- LCD ----------------
void updateLcd() {
  if (msgUntil) { if (millis() < msgUntil) return; msgUntil = 0; keyBuf = ""; }
  if (!configured) { lcdLines(center("GES HP Washer"), "", center("NOT SET UP"), center("Use app Device setup")); return; }
  if (sessionActive) {
    long left = (long)(sessionEndMs - millis()) / 1000;
    String status = !safetyOk ? "SAFETY STOP" : !waterOk ? "NO WATER - wait" : pumpOn ? "PUMP ON" : "Press the gun";
    lcdLines(center(SITE_TITLE), center(sessionName), center("Time left " + mmss(left)), center(status));
    return;
  }
  if (completeUntil && millis() < completeUntil) { lcdLines(center(SITE_TITLE), "", center("WASH COMPLETE"), center("Thank you!")); return; }
  completeUntil = 0;
  if (WiFi.status() != WL_CONNECTED) { lcdLines(center(SITE_TITLE), "", center("No WiFi"), center("Reconnecting...")); return; }
  if (!safetyOk) { lcdLines(center(SITE_TITLE), "", center("OUT OF ORDER"), center("Call the attendant")); return; }
  if (!waterOk) { lcdLines(center(SITE_TITLE), "", center("NO WATER"), center("Please wait")); return; }
  String hint = USE_QR && USE_KEYPAD ? "Scan QR or type code" : USE_KEYPAD ? "Type code, press #" : "Scan your QR code";
  lcdLines(center(SITE_TITLE), "", center("READY"), center(hint));
}

// ---------------- settings from the app ----------------
void loadConfig() {
  WIFI_SSID = prefs.getString("ssid", "");
  WIFI_PASSWORD = prefs.getString("pass", "");
  DEVICE_KEY = prefs.getString("key", "");
  SUPABASE_URL = prefs.getString("url", DEFAULT_URL);
  SUPABASE_ANON_KEY = prefs.getString("anon", DEFAULT_ANON);
  SITE_TITLE = prefs.getString("title", "GES HP Washer");
  BAY_ID = prefs.getInt("bay", 0);
  POLL_MS = constrain(prefs.getInt("poll", 3000), 1000, 10000);
  MIN_OFF_MS = constrain(prefs.getInt("minoff", 2), 0, 10) * 1000UL;
  GUN_CLOSED_ON_PRESS = prefs.getBool("gunc", true);
  FLOAT_CLOSED_WHEN_OK = prefs.getBool("floatc", true);
  USE_SAFETY = prefs.getBool("safety", false);
  SAFETY_CLOSED_WHEN_OK = prefs.getBool("safetyc", true);
  String inp = prefs.getString("input", "both");
  USE_QR = inp != "keypad";
  USE_KEYPAD = inp != "qr";
  configured = BAY_ID > 0 && WIFI_SSID.length() > 0;
}

void printInfo() {
  JsonDocument d;
  d["fw"] = FW_VERSION; d["device"] = "GES-HPWASHER"; d["board"] = "ESP32"; d["configured"] = configured;
  d["bay"] = BAY_ID; d["title"] = SITE_TITLE; d["poll"] = POLL_MS;
  d["input"] = USE_QR && USE_KEYPAD ? "both" : (USE_KEYPAD ? "keypad" : "qr");
  d["gun_pressed"] = gunPressed; d["water_ok"] = waterOk; d["safety_ok"] = safetyOk; d["pump_on"] = pumpOn;
  d["in_use"] = sessionActive; d["seconds_left"] = sessionActive ? (long)(sessionEndMs - millis()) / 1000 : 0;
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
  contactor(false);
  prefs.putString("ssid", ssid);
  prefs.putString("pass", d["pass"] | "");
  prefs.putString("key", d["key"] | "");
  if (d["url"].is<const char*>()) prefs.putString("url", d["url"].as<String>());
  if (d["anon"].is<const char*>()) prefs.putString("anon", d["anon"].as<String>());
  prefs.putString("title", String(d["title"] | "GES HP Washer").substring(0, 20));
  prefs.putInt("bay", bay);
  prefs.putInt("poll", constrain((int)(d["poll"] | 3000), 1000, 10000));
  prefs.putInt("minoff", constrain((int)(d["min_off_s"] | 2), 0, 10));
  prefs.putBool("gunc", d["gun_closed_on_press"] | true);
  prefs.putBool("floatc", d["float_closed_when_ok"] | true);
  prefs.putBool("safety", d["safety_enabled"] | false);
  prefs.putBool("safetyc", d["safety_closed_when_ok"] | true);
  { String inp = d["input"] | "both"; if (inp != "qr" && inp != "keypad") inp = "both"; prefs.putString("input", inp); }
  Serial.println("CFG OK"); Serial.flush(); delay(500);
  ESP.restart();
}

void handleSerialLine(String line) {
  line.trim();
  if (!line.length()) return;
  if (line == "PING") { Serial.println("PONG GES-HPWASHER " FW_VERSION); return; }
  if (line == "INFO") { printInfo(); return; }
  if (line == "RESET") { contactor(false); prefs.clear(); Serial.println("RESET OK"); Serial.flush(); delay(300); ESP.restart(); return; }
  if (line.startsWith("CFG ")) { applyConfig(line.substring(4)); return; }
  if (line.length() == 6) { handleCode(line); return; }
  Serial.println("Commands: PING | INFO | CFG {json} | RESET | 6-digit code");
}

// ---------------- network task (core 0): everything that can wait on the internet ----------------
void netTask(void*) {
  for (;;) {
    ensureWiFi();
    if (WiFi.status() == WL_CONNECTED) {
      if (codeRequest) { String c = reqCode; validateCode(c); codeRequest = false; }
      bool busy = sessionActive, ready = waterOk && safetyOk;
      bool changed = !everSent || busy != sentBusy || ready != sentReady;
      if (changed || reportWanted || millis() - lastReport >= 10000) {
        reportWanted = false;
        lastReport = millis();
        if (!reportState() && !changed) lastReport = millis() - 7000;   // heartbeat failed: retry in about 3 s
      }
      if (idleResetWanted) { idleResetWanted = false; resetBayIdle(); }
      // phone starts (wait for the clock on the first poll so a restart can resume)
      if (millis() - lastPoll >= POLL_MS && (resumeChecked || clockOk() || millis() > 20000)) { lastPoll = millis(); pollBay(); }
    } else if (codeRequest) {
      codeRequest = false;
      requestMessage("OFFLINE", "No internet. Please call the attendant.");
    }
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

void setup() {
  digitalWrite(PIN_CONTACTOR, RELAY_ACTIVE_LOW ? HIGH : LOW);   // pump OFF before anything else
  pinMode(PIN_CONTACTOR, OUTPUT);
  pumpOn = false;
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  prefs.begin("ges", false);
  loadConfig();
  lastFiredId = prefs.getString("lastFired", "");
  pinMode(PIN_GUN, INPUT_PULLUP);
  pinMode(PIN_SAFETY, INPUT_PULLUP);
  pinMode(PIN_FLOAT, INPUT_PULLUP);
  for (int r = 0; r < 4; r++) { pinMode(KP_ROWS[r], OUTPUT); digitalWrite(KP_ROWS[r], HIGH); }
  for (int c = 0; c < 4; c++) pinMode(KP_COLS[c], INPUT_PULLUP);
  Scanner.begin(9600, SERIAL_8N1, SCAN_RX, SCAN_TX);
  Wire.begin(LCD_SDA, LCD_SCL);
  lcd.init(); lcd.backlight(); lcd.clear();
  esp_task_wdt_config_t wdt = { .timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);
  setenv("TZ", "UTC0", 1); tzset();
  // settle the inputs so the first screen is right
  for (int i = 0; i < 20; i++) { handleInputs(); delay(10); }
  Serial.println("GES-HPWASHER " FW_VERSION " READY");
  if (!configured) { updateLcd(); Serial.println("NOT CONFIGURED - use the app Device setup"); return; }
  lcdLines(center(SITE_TITLE), "", center("Connecting WiFi..."), "");
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) { esp_task_wdt_reset(); delay(100); }
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.printf("GES HP washer - Bay %d\n", BAY_ID);
  xTaskCreatePinnedToCore(netTask, "net", 12288, nullptr, 1, nullptr, 0);
}

void loop() {
  esp_task_wdt_reset();
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') { if (serialBuf.length()) { handleSerialLine(serialBuf); serialBuf = ""; } }
    else if (serialBuf.length() < 2048) serialBuf += c;
  }
  handleInputs();
  if (!configured) { contactor(false); updateLcd(); delay(10); return; }
  handlePump();           // safety first: runs every loop, never waits on the network
  if (startReady) {
    String n = startName; long sec = startSecs; bool fromCode = startId.length() > 0;
    startReady = false;
    if (!sessionActive) { if (fromCode) showMessage("WASH STARTED", n, 3000); startSession(n, sec); }
  }
  if (resultReady) { resultReady = false; showMessage(resTitle, resMsg); }
  handleKeypad();
  handleScanner();
  handlePump();
  updateLcd();
  delay(10);
}
