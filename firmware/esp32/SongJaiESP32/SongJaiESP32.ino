#include <WiFi.h>

#include "Telemetry.h"
#include "FirebasePublisher.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

#ifndef SONGJAI_FIREBASE_API_KEY
#define SONGJAI_FIREBASE_API_KEY ""
#endif
#ifndef SONGJAI_FIREBASE_DATABASE_URL
#define SONGJAI_FIREBASE_DATABASE_URL ""
#endif
#ifndef SONGJAI_FIREBASE_EMAIL
#define SONGJAI_FIREBASE_EMAIL ""
#endif
#ifndef SONGJAI_FIREBASE_PASSWORD
#define SONGJAI_FIREBASE_PASSWORD ""
#endif

// YD-ESP32-23 2022-V1.3: header marked 18, between 17 and 8.
#ifndef SONGJAI_TELEMETRY_RX_GPIO
#define SONGJAI_TELEMETRY_RX_GPIO 18
#endif

static constexpr int telemetryRxGpio = SONGJAI_TELEMETRY_RX_GPIO;
static constexpr uint32_t telemetryTimeoutMs = 1500;
static TelemetryParser telemetryParser;
static bool telemetryReady = false;
static bool telemetryOnline = false;
static uint32_t lastTelemetryMs = 0;
static uint32_t lastOfflineReportMs = 0;
static uint32_t rejectedFrames = 0;
static bool wifiReady = false;
static bool wasConnected = false;
static uint32_t lastAttemptMs = 0;
static uint32_t lastReportMs = 0;

static void startTelemetry() {
  if (telemetryRxGpio < 0) {
    Serial.println("Telemetry RX disabled: set the verified carrier GPIO before uploading.");
    return;
  }
  Serial1.setRxBufferSize(512);
  // A specified RX and TX=-1 leaves TX unassigned on a fresh Serial1.
  Serial1.begin(115200, SERIAL_8N1, telemetryRxGpio, -1);
  telemetryReady = static_cast<bool>(Serial1);
  lastTelemetryMs = millis();
  if (telemetryReady) {
    Serial.printf("Telemetry: UART1 RX GPIO%d, waiting for STM32\n", telemetryRxGpio);
  } else {
    Serial.println("Telemetry: UART1 initialization failed");
  }
}

static void printTelemetry(const TelemetrySnapshot &snapshot) {
  char positions[128] = {};
  size_t used = 0;
  for (uint32_t i = 0; i < snapshot.targetCount; ++i) {
    const TelemetryTarget &target = snapshot.targets[i];
    used += snprintf(positions + used, sizeof(positions) - used, " T%lu=(%d,%d)mm",
                     static_cast<unsigned long>(target.slot), target.xMm, target.yMm);
    if (snapshot.includesSpeed) {
      used += snprintf(positions + used, sizeof(positions) - used, "/%dcm/s", target.speedCmPerSecond);
    }
  }
  Serial.printf("STM32 seq=%lu uptime=%lums door=%s alarm=%s reason=%s radar=%s targets=%lu%s rejected=%lu\n",
                static_cast<unsigned long>(snapshot.sequence), static_cast<unsigned long>(snapshot.uptimeMs),
                snapshot.door, snapshot.alarm, snapshot.reason, snapshot.radar,
                static_cast<unsigned long>(snapshot.targetCount), positions,
                static_cast<unsigned long>(rejectedFrames));
}

static void pollTelemetry() {
  if (!telemetryReady) {
    return;
  }
  // Bound the work even if a noisy line continuously fills the RX buffer.
  for (unsigned int remaining = 256; remaining != 0 && Serial1.available() > 0; --remaining) {
    int byte = Serial1.read();
    if (byte < 0) {
      break;
    }
    TelemetrySnapshot snapshot;
    TelemetryParser::Result result = telemetryParser.push(static_cast<char>(byte), snapshot);
    if (result == TelemetryParser::Result::Rejected) {
      ++rejectedFrames;
    } else if (result == TelemetryParser::Result::Accepted) {
      lastTelemetryMs = millis();
      if (!telemetryOnline) {
        Serial.println("Telemetry: STM32 link online");
        telemetryOnline = true;
      }
      printTelemetry(snapshot);
      acceptFirebaseTelemetry(snapshot);
    }
  }
  uint32_t now = millis();
  if (now - lastTelemetryMs >= telemetryTimeoutMs &&
      (telemetryOnline || lastOfflineReportMs == 0 || now - lastOfflineReportMs >= 5000U)) {
    if (telemetryOnline || lastOfflineReportMs == 0) {
      telemetryParser.reset();
    }
    telemetryOnline = false;
    markFirebaseLinkOffline();
    lastOfflineReportMs = now;
    Serial.printf("Telemetry: STM32 link offline (no valid frame, rejected=%lu)\n",
                  static_cast<unsigned long>(rejectedFrames));
  }
}

static void reportWiFiEvent(arduino_event_id_t event, arduino_event_info_t info) {
  const auto uptime = static_cast<unsigned long>(millis());
  if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED) {
    Serial.printf("Wi-Fi event: associated on channel %u (uptime=%lu ms)\n",
                  static_cast<unsigned>(info.wifi_sta_connected.channel), uptime);
  } else if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    Serial.printf("Wi-Fi event: disconnected, reason=%u (uptime=%lu ms)\n",
                  static_cast<unsigned>(info.wifi_sta_disconnected.reason), uptime);
  }
}

void setup() {
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
  Serial.setTxTimeoutMs(5);
#endif
  delay(1000);
  Serial.println("SongJai ESP32-S3");
  startTelemetry();
  if (SONGJAI_WIFI_SSID[0] == '\0') {
    Serial.println("Edit secrets.h with your Wi-Fi name/password, then upload again.");
    return;
  }
  WiFi.onEvent(reportWiFiEvent);
  if (!WiFi.mode(WIFI_STA)) {
    Serial.println("Wi-Fi station initialization failed");
    return;
  }
  WiFi.setAutoReconnect(true);
  WiFi.begin(SONGJAI_WIFI_SSID, SONGJAI_WIFI_PASSWORD);
  lastAttemptMs = millis();
  wifiReady = true;
  Serial.println("Connecting to configured Wi-Fi...");
  startFirebase(SONGJAI_FIREBASE_API_KEY, SONGJAI_FIREBASE_DATABASE_URL,
                SONGJAI_FIREBASE_EMAIL, SONGJAI_FIREBASE_PASSWORD);
}

static void pollWiFi(uint32_t now) {
  if (!wifiReady) {
    return;
  }

  wl_status_t status = WiFi.status();
  if (status == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0)) {
    if (!wasConnected || now - lastReportMs >= 5000U) {
      Serial.print("Connected. IP: ");
      Serial.print(WiFi.localIP());
      Serial.printf(" | RSSI: %ld dBm\n", static_cast<long>(WiFi.RSSI()));
      lastReportMs = now;
    }
    wasConnected = true;
    return;
  }

  if (wasConnected) {
    Serial.println("Wi-Fi connection lost. Waiting to reconnect...");
    lastAttemptMs = now;
    wasConnected = false;
  }
  if (now - lastReportMs >= 1000U) {
    Serial.printf("Waiting for Wi-Fi/IP (status %d)...\n", static_cast<int>(status));
    lastReportMs = now;
  }
  if (now - lastAttemptMs >= 30000U) {
    Serial.println("No IP after 30 seconds. Check 2.4 GHz network/password; retrying.");
    WiFi.reconnect();
    lastAttemptMs = now;
  }
}

void loop() {
  pollTelemetry();
  pollWiFi(millis());
  delay(1);
}
