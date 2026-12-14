/*
  GES Code Controller - SINGLE BOX firmware (one ESP32-DEV: keypad + LCD + 8 relays)
  ----------------------------------------------------------------------------------
  Same firmware for every site. Flash and set up from the app: Sites -> Device setup
  -> "Single box" (Chrome or Edge on a laptop).

  Board: ESP32-DEV, 38 pin (CH340 or CP2102 USB)
    LCD 20x4 I2C (0x27):   SDA -> GPIO 21, SCL -> GPIO 22, VCC 5 V, GND
    Keypad 4x4 rows:       R1-R4 -> GPIO 13, 14, 27, 26
    Relays, keypad columns, BUSY and READY: the layout depends on how many relays the site uses.
    The app works it out (Sites -> Washes & relays -> Wiring) and sends it with the settings:
      up to 4 relays: no extra resistors; 5-6 relays: BUSY/READY need a pull-up;
      7-8 relays: also keypad columns on GPIO 34/35 need a 10k pull-up to 3V3.
    Relays are active LOW (relay board JD-VCC jumper removed, VCC = 3V3, JD-VCC = 5 V).
    # = OK, * = clear, D = backspace. Not used (boot pins): GPIO 0, 2, 12, 15.

  - LCD steps: DRIVE IN -> IN POSITION (type code) -> WASHING -> WASH COMPLETE.
  - Codes typed on the keypad are checked with GES Code Controller; a valid code switches
    the programme relay + vehicle option relays together for the pulse time.
  - Washes started another way (customer's phone, dashboard) are picked up and fired too.
  - Reports READY / BUSY to the app (every change + every 10 s).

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

#define FW_VERSION "1.1.0"
#define LCD_SDA 21
#define LCD_SCL 22
#define LCD_ADDR 0x27
#define RESULT_SHOW_MS 6000

// Pin layout: the app works it out from the number of relays (Sites -> Wiring) and sends it
// with the settings. These are the defaults (8 relays) until the app sends a layout.
const int  MAX_RELAYS = 8;
const bool RELAY_ACTIVE_LOW = true;
int RELAY_PINS[8] = { 4, 5, 16, 17, 18, 19, 23, 32 };
int BUSY_PIN = 36, READY_PIN = 39;            // opto pulls LOW when the machine signal is on
int KP_ROWS[4] = { 13, 14, 27, 26 };
int KP_COLS[4] = { 25, 33, 34, 35 };          // 34-39 are input-only: they need a pull-up to 3V3
const int OUT_OK[] = { 4, 5, 13, 14, 16, 17, 18, 19, 23, 25, 26, 27, 32, 33 };
bool outOk(int p) { for (int x : OUT_OK) if (x == p) return true; return false; }
bool inOk(int p) { return outOk(p) || p == 34 || p == 35 || p == 36 || p == 39; }
const char KP_MAP[4][4] = { { '1', '2', '3', 'A' }, { '4', '5', '6', 'B' }, { '7', '8', '9', 'C' }, { '*', '0', '#', 'D' } };

const char* DEFAULT_URL  = "https://kksegdssydjfngyztwod.supabase.co";
const char* DEFAULT_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtrc2VnZHNzeWRqZm5neXp0d29kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA4NzY3ODIsImV4cCI6MjEwNjQ1Mjc4Mn0.5Pot_L3GdYFEKX0l8kv1tMlS7qBj_NpRb_LTuCar__o";

String WIFI_SSID, WIFI_PASSWORD, DEVICE_KEY, SUPABASE_URL, SUPABASE_ANON_KEY, SITE_TITLE;
int  BAY_ID = 0, RELAY_COUNT = 4;
bool USE_BUSY = false, USE_READY = false, configured = false;
unsigned long PULSE_MS = 1000, POLL_MS = 3000;

Preferences prefs;
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);

String serialBuf, lastFiredId, shownKey, keyBuf;
unsigned long showUntil = 0, lastPoll = 0, resetAt = 0, wifiRetryAt = 0, completeUntil = 0;
bool busyState = false, busyCand = false, readyState = false, readyCand = false;
unsigned long busyChangedAt = 0, readyChangedAt = 0, lastReport = 0;
bool sentBusy = false, sentReady = false, everSent = false;

void reportNow();
void loadPins();

// ---------------- relays ----------------
void relayWrite(int idx, bool on) {
  if (idx < 0 || idx >= MAX_RELAYS || RELAY_PINS[idx] < 0) return;
  digitalWrite(RELAY_PINS[idx], (on ^ RELAY_ACTIVE_LOW) ? HIGH : LOW);
}
void allRelaysOff() { for (int i = 0; i < MAX_RELAYS; i++) relayWrite(i, false); }

void pulseRelays(const int* relays, int n, unsigned long ms) {
  if (n <= 0) return;
  if (ms < 100 || ms > 30000) ms = PULSE_MS;
  bool on[MAX_RELAYS] = { false };
  for (int i = 0; i < n; i++) {
    int idx = relays[i] - 1;
    if (idx < 0 || idx >= RELAY_COUNT || idx >= MAX_RELAYS) idx = 0;   // out of range -> relay 1
    on[idx] = true;
  }
  Serial.print("[RELAY] On together:");
  for (int i = 0; i < MAX_RELAYS; i++) if (on[i]) { Serial.printf(" %d", i + 1); relayWrite(i, true); }
  Serial.printf(" for %lu ms\n", ms);
  unsigned long start = millis();
  while (millis() - start < ms) { esp_task_wdt_reset(); delay(10); }
  allRelaysOff();
}

int relaysFromJson(JsonVariantConst arr, int fallback, int* out) {
  int n = 0;
  if (arr.is<JsonArrayConst>()) for (JsonVariantConst v : arr.as<JsonArrayConst>()) { int r = v | 0; if (r >= 1 && r <= 16 && n < MAX_RELAYS) out[n++] = r; }
  if (n == 0) out[n++] = fallback;
  return n;
}

int legacyRelay(const String& t) {
  if (t == "standard") return 2;
  if (t == "premium") return 3;
  if (t == "ultimate") return 4;
  return 1;
}

void rememberFired(const String& id) { lastFiredId = id; prefs.putString("lastFired", id); }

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

String idleKey() {
  if (WiFi.status() != WL_CONNECTED) return "nowifi";
  if (USE_BUSY && busyState) return "busy";
  if (completeUntil && millis() < completeUntil) return "complete";
  if (USE_READY && !readyState) return "notready";
  return "code";
}

void showIdle(bool force = false) {
  String k = idleKey();
  if (!force && k == shownKey) return;
  shownKey = k;
  if (k == "nowifi") lcdLines(center(SITE_TITLE), "", center("No WiFi"), center("Reconnecting..."));
  else if (k == "busy") lcdLines(center(SITE_TITLE), "", center("WASHING"), center("Please wait"));
  else if (k == "complete") lcdLines(center(SITE_TITLE), "", center("WASH COMPLETE"), center("Please drive out"));
  else if (k == "notready") lcdLines(center(SITE_TITLE), "", center("DRIVE IN"), center("Position your vehicle"));
  else if (USE_READY) lcdLines(center(SITE_TITLE), "", center("IN POSITION"), center("Type code, press #"));
  else lcdLines(center(SITE_TITLE), "", center("Type your wash code"), center("then press #"));
}

void showMessage(const String& title, const String& msg, unsigned long ms = RESULT_SHOW_MS) {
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
  showUntil = millis() + ms;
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

void resetBayIdle() {
  String resp;
  postJson("/rest/v1/rpc/reset_bay_idle", String("{\"p_bay_id\":") + BAY_ID + "}", resp);
}

// ---------------- washes started elsewhere (customer phone, dashboard) ----------------
void pollBay() {
  WiFiClientSecure client; client.setInsecure();
  HTTPClient http; http.setTimeout(5000);
  String url = SUPABASE_URL + "/rest/v1/wash_bay_status?select=status,current_wash_type,current_code,current_relay,current_relays,current_wash_name,pulse_ms&id=eq." + BAY_ID;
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
  if (p >= 100 && p <= 30000) PULSE_MS = p;
  String status = doc[0]["status"] | "";
  String washId = doc[0]["current_code"] | "";
  if (status == "washing" && washId.length() && washId != lastFiredId) {
    int relay = doc[0]["current_relay"] | 0;
    if (relay < 1) relay = legacyRelay(doc[0]["current_wash_type"] | "");
    int list[MAX_RELAYS];
    int n = relaysFromJson(doc[0]["current_relays"], relay, list);
    bool hasMain = false;                         // ignore a stale relay list that doesn't match this wash
    for (int i = 0; i < n; i++) if (list[i] == relay) hasMain = true;
    if (!hasMain) { list[0] = relay; n = 1; }
    rememberFired(washId);
    Serial.printf("[BAY %d] Started elsewhere: %s\n", BAY_ID, washId.c_str());
    showMessage("WASH STARTING", String(doc[0]["current_wash_name"] | "Wash") + " - stay in your vehicle", 10000);
    pulseRelays(list, n, PULSE_MS);
    completeUntil = 0;
    resetAt = millis() + 15000;
  }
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
    if (relay < 1) relay = legacyRelay(doc["wash_type"] | "");
    String washId = doc["wash_id"] | "";
    if (washId.length()) rememberFired(washId);   // so the bay poll doesn't fire it twice
    showMessage("WASH STARTING", wash + " - stay in your vehicle", 10000);
    int list[MAX_RELAYS];
    int n = relaysFromJson(doc["relays"], relay, list);
    pulseRelays(list, n, PULSE_MS);
    completeUntil = 0;
    resetAt = millis() + 15000;
    return;
  }
  if (doc["not_ready"] | false) { showMessage("DRIVE IN", doc["error"] | "Position your vehicle first. Your code was NOT used."); return; }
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

void handleCode(String raw) {
  raw.trim();
  String code;
  for (size_t i = 0; i < raw.length(); i++) if (isDigit(raw[i])) code += raw[i];
  if (code.length() != 6) { showMessage("NOT A WASH CODE", "Wash codes have 6 digits."); return; }
  if (!configured) { showMessage("NOT SET UP", "Use the app Device setup."); return; }
  if (USE_BUSY && busyState) { showMessage("WASHING", "Machine busy washing. Please wait. Your code was NOT used."); return; }
  if (USE_READY && !readyState) { showMessage("DRIVE IN", "Position your vehicle first. Your code was NOT used."); return; }
  if (WiFi.status() != WL_CONNECTED && !waitWiFi(8000)) { showMessage("OFFLINE", "No internet. Please call the attendant."); return; }
  reportNow();   // make sure the server has the latest READY / BUSY before it checks the code
  validateCode(code);
}

// ---------------- machine READY / BUSY (local opto inputs) ----------------
bool reportState() {
  String resp;
  String body = String("{\"p_bay\":") + BAY_ID + ",\"p_key\":\"" + DEVICE_KEY + "\",\"p_busy\":" + (busyState ? "true" : "false") + ",\"p_ready\":" + (readyState ? "true" : "false") + "}";
  int code = postJson("/rest/v1/rpc/report_bay_state", body, resp);
  Serial.printf("[STATE] busy=%d ready=%d -> HTTP %d %s\n", busyState, readyState, code, resp.c_str());
  if (code == 200 && resp.indexOf("true") >= 0) { sentBusy = busyState; sentReady = readyState; everSent = true; return true; }
  if (code == 200) Serial.println("[STATE] Rejected - check bay number / device key");
  return false;
}

void reportNow() {
  if (!USE_BUSY && !USE_READY) return;
  if (!everSent || busyState != sentBusy || readyState != sentReady) { lastReport = millis(); reportState(); }
}

void handleInputs() {
  if (!USE_BUSY && !USE_READY) return;
  bool wasBusy = busyState;
  if (USE_BUSY) {
    bool b = digitalRead(BUSY_PIN) == LOW;
    if (b != busyCand) { busyCand = b; busyChangedAt = millis(); }
    if (millis() - busyChangedAt >= 300) busyState = busyCand;
  }
  if (USE_READY) {
    bool r = digitalRead(READY_PIN) == LOW;
    if (r != readyCand) { readyCand = r; readyChangedAt = millis(); }
    if (millis() - readyChangedAt >= 300) readyState = readyCand;
  } else readyState = !busyState;
  if (USE_BUSY && wasBusy && !busyState) completeUntil = millis() + 20000;   // wash finished -> "Please drive out"
  if (busyState) completeUntil = 0;

  bool changed = !everSent || busyState != sentBusy || readyState != sentReady;
  if ((changed || millis() - lastReport >= 10000) && WiFi.status() == WL_CONNECTED) {
    lastReport = millis();
    if (!reportState() && !changed) lastReport = millis() - 7000;   // heartbeat failed: try again in about 3 s
  }
}

// ---------------- keypad ----------------
char lastKey = 0, candKey = 0;
unsigned long keyScanAt = 0;

void keypadBegin() {
  for (int r = 0; r < 4; r++) { pinMode(KP_ROWS[r], OUTPUT); digitalWrite(KP_ROWS[r], HIGH); }
  for (int c = 0; c < 4; c++) pinMode(KP_COLS[c], KP_COLS[c] >= 34 ? INPUT : INPUT_PULLUP);   // 34-39: external pull-up
}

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
  showUntil = millis() + 20000;   // clears itself after 20 s without a key
  shownKey = "";
}

void handleKeypad() {
  if (millis() - keyScanAt < 20) return;
  keyScanAt = millis();
  char k = keypadRead();
  if (k != candKey) { candKey = k; return; }   // must read the same twice in a row (40 ms debounce)
  if (k == lastKey) return;                    // only act on a new press
  lastKey = k;
  if (!k) return;
  if (k >= '0' && k <= '9') {
    if (USE_BUSY && busyState) { showMessage("WASHING", "Please wait for the wash to finish."); return; }
    if (USE_READY && !readyState) { showMessage("DRIVE IN", "Position your vehicle first, then enter your code."); return; }
    if (keyBuf.length() < 6) keyBuf += k;
    showKeyEntry();
  }
  else if (k == '*') { keyBuf = ""; showKeyEntry(); }
  else if (k == 'D') { if (keyBuf.length()) keyBuf.remove(keyBuf.length() - 1); showKeyEntry(); }
  else if (k == '#') {
    if (keyBuf.length() != 6) { showKeyEntry(); return; }
    String code = keyBuf; keyBuf = "";
    handleCode(code);
  }
}

// ---------------- settings from the app ----------------
void loadConfig() {
  WIFI_SSID = prefs.getString("ssid", "");
  WIFI_PASSWORD = prefs.getString("pass", "");
  DEVICE_KEY = prefs.getString("key", "");
  SUPABASE_URL = prefs.getString("url", DEFAULT_URL);
  SUPABASE_ANON_KEY = prefs.getString("anon", DEFAULT_ANON);
  SITE_TITLE = prefs.getString("title", "GES Car Wash");
  BAY_ID = prefs.getInt("bay", 0);
  RELAY_COUNT = constrain(prefs.getInt("relays", 4), 1, MAX_RELAYS);
  PULSE_MS = constrain(prefs.getInt("pulse", 1000), 100, 30000);
  POLL_MS = constrain(prefs.getInt("poll", 3000), 1000, 10000);
  USE_BUSY = prefs.getBool("busy", false);
  USE_READY = prefs.getBool("ready", false);
  loadPins();
  configured = BAY_ID > 0 && WIFI_SSID.length() > 0;
}

// pins saved as "4,5,16,17|13,14,27,26|25,33,32,23|19|18" = relays | keypad rows | keypad cols | busy | ready
void loadPins() {
  String s = prefs.getString("pins", "");
  if (!s.length()) return;
  int part = 0, idx = 0, rel[8], nRel = 0, rows[4], cols[4], nRow = 0, nCol = 0, busy = -1, ready = -1;
  String num;
  for (size_t i = 0; i <= s.length(); i++) {
    char ch = i < s.length() ? s[i] : '|';
    if (isDigit(ch)) { num += ch; continue; }
    if (num.length()) {
      int v = num.toInt(); num = "";
      if (part == 0 && nRel < 8) rel[nRel++] = v;
      else if (part == 1 && nRow < 4) rows[nRow++] = v;
      else if (part == 2 && nCol < 4) cols[nCol++] = v;
      else if (part == 3) busy = v;
      else if (part == 4) ready = v;
    }
    if (ch == '|') part++;
    (void)idx;
  }
  bool ok = nRel >= 1 && nRow == 4 && nCol == 4 && inOk(busy) && inOk(ready);
  for (int i = 0; i < nRel; i++) ok = ok && outOk(rel[i]);
  for (int i = 0; i < 4 && ok; i++) ok = outOk(rows[i]) && inOk(cols[i]);
  if (!ok) { Serial.println("[PINS] Saved layout not valid - using defaults"); return; }
  for (int i = 0; i < 8; i++) RELAY_PINS[i] = i < nRel ? rel[i] : -1;
  for (int i = 0; i < 4; i++) { KP_ROWS[i] = rows[i]; KP_COLS[i] = cols[i]; }
  BUSY_PIN = busy; READY_PIN = ready;
}

void printInfo() {
  JsonDocument d;
  d["fw"] = FW_VERSION; d["device"] = "GES-SINGLE"; d["board"] = "ESP32"; d["configured"] = configured;
  d["bay"] = BAY_ID; d["title"] = SITE_TITLE; d["relays"] = RELAY_COUNT; d["pulse"] = PULSE_MS; d["poll"] = POLL_MS;
  d["busy"] = USE_BUSY; d["ready"] = USE_READY; d["machine_busy"] = busyState; d["machine_ready"] = readyState;
  d["ssid"] = WIFI_SSID; d["wifi"] = WiFi.status() == WL_CONNECTED; d["rssi"] = WiFi.RSSI(); d["ip"] = WiFi.localIP().toString();
  d["has_key"] = DEVICE_KEY.length() > 0;
  JsonArray rp = d["relay_pins"].to<JsonArray>(); for (int i = 0; i < MAX_RELAYS; i++) if (RELAY_PINS[i] >= 0) rp.add(RELAY_PINS[i]);
  JsonArray kc = d["keypad_cols"].to<JsonArray>(); for (int i = 0; i < 4; i++) kc.add(KP_COLS[i]);
  d["busy_pin"] = BUSY_PIN; d["ready_pin"] = READY_PIN;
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
  prefs.putString("title", String(d["title"] | "GES Car Wash").substring(0, 20));
  prefs.putInt("bay", bay);
  prefs.putInt("relays", constrain((int)(d["relays"] | 4), 1, MAX_RELAYS));
  prefs.putInt("pulse", constrain((int)(d["pulse"] | 1000), 100, 30000));
  prefs.putInt("poll", constrain((int)(d["poll"] | 3000), 1000, 10000));
  prefs.putBool("busy", d["busy"] | false);
  prefs.putBool("ready", d["ready"] | false);
  if (d["pins"].is<const char*>()) prefs.putString("pins", d["pins"].as<String>());
  prefs.putString("lastFired", "");
  Serial.println("CFG OK"); Serial.flush(); delay(500);
  ESP.restart();
}

void handleSerialLine(String line) {
  line.trim();
  if (!line.length()) return;
  if (line == "PING") { Serial.println("PONG GES-SINGLE " FW_VERSION); return; }
  if (line == "INFO") { printInfo(); return; }
  if (line == "RESET") { prefs.clear(); Serial.println("RESET OK"); Serial.flush(); delay(300); ESP.restart(); return; }
  if (line.startsWith("CFG ")) { applyConfig(line.substring(4)); return; }
  if (line.length() == 6) { handleCode(line); return; }
  Serial.println("Commands: PING | INFO | CFG {json} | RESET | 6-digit code");
}

void setup() {
  prefs.begin("ges", false);
  loadPins();
  for (int i = 0; i < MAX_RELAYS; i++) if (RELAY_PINS[i] >= 0) { digitalWrite(RELAY_PINS[i], RELAY_ACTIVE_LOW ? HIGH : LOW); pinMode(RELAY_PINS[i], OUTPUT); relayWrite(i, false); }   // all relays OFF first
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  loadConfig();
  lastFiredId = prefs.getString("lastFired", "");
  pinMode(BUSY_PIN, BUSY_PIN >= 34 ? INPUT : INPUT_PULLUP);     // 34-39: pull-up from the opto board or a 10k
  pinMode(READY_PIN, READY_PIN >= 34 ? INPUT : INPUT_PULLUP);
  keypadBegin();
  Wire.begin(LCD_SDA, LCD_SCL);
  lcd.init(); lcd.backlight();
  esp_task_wdt_config_t wdt = { .timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);
  Serial.println("GES-SINGLE " FW_VERSION " READY");
  if (!configured) { lcdLines(center("GES Code Controller"), "", center("NOT SET UP"), center("Use app Device setup")); Serial.println("NOT CONFIGURED - use the app Device setup"); return; }
  // first reading of the machine inputs, so the LCD starts on the right step
  busyCand = busyState = USE_BUSY && digitalRead(BUSY_PIN) == LOW;
  readyCand = readyState = USE_READY ? digitalRead(READY_PIN) == LOW : !busyState;
  lcdLines(center(SITE_TITLE), "", center("Connecting WiFi..."));
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);            // steadier WiFi inside an enclosure
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID.c_str(), WIFI_PASSWORD.c_str());
  wifiRetryAt = millis() + 15000;
  waitWiFi(15000);
  Serial.printf("GES single box - Bay %d, %d relays\n", BAY_ID, RELAY_COUNT);
  showIdle(true);
}

void loop() {
  esp_task_wdt_reset();
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') { if (serialBuf.length()) { handleSerialLine(serialBuf); serialBuf = ""; } }
    else if (serialBuf.length() < 2048) serialBuf += c;
  }
  if (!configured) { delay(10); return; }
  handleKeypad();
  handleInputs();
  ensureWiFi();
  if (WiFi.status() == WL_CONNECTED && millis() - lastPoll >= POLL_MS) { lastPoll = millis(); pollBay(); }
  if (resetAt && millis() > resetAt) { resetAt = 0; if (WiFi.status() == WL_CONNECTED) resetBayIdle(); }
  if (showUntil && millis() > showUntil) { showUntil = 0; keyBuf = ""; showIdle(true); }
  if (!showUntil) showIdle();
  delay(10);
}
