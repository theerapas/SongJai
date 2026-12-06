#include "FirebasePublisher.h"
#include "FirebaseTransport.h"

#include <WiFi.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <time.h>

namespace {
constexpr uint64_t linkTimeoutMs = 1500;
constexpr size_t maxPending = 32;
constexpr time_t earliestValidClock = 1700000000;

struct Status {
  uint32_t sequence;
  uint32_t uptime;
  char door[7];
  char alarm[9];
  char reason[17];
  bool radarLive;
  uint32_t targetCount;
  TelemetryTarget targets[3];
};

enum class WriteKind { None, State, Status, LinkLost, LinkRestored, Stm32Restart };

struct Event {
  WriteKind kind;
  Status status;
  uint32_t count;
  uint32_t dropped;
  uint64_t createdAt;
};

struct PendingWrite {
  WriteKind kind;
  Status status;
  bool haveStatus;
  bool linkLive;
  Event event;
};

uint64_t nowMs() { return esp_timer_get_time() / 1000; }

class Bridge {
 public:
  void accept(const Status &status, uint64_t now) {
    expire(now);
    bool changed = !haveStatus || status.radarLive != latest.radarLive ||
                   strcmp(status.door, latest.door) != 0 ||
                   strcmp(status.alarm, latest.alarm) != 0 ||
                   strcmp(status.reason, latest.reason) != 0;
    if (!linkLive) {
      if (haveStatus) enqueue(WriteKind::LinkRestored, now);
      linkLive = true;
      urgent = true;
    }
    if (haveStatus && status.uptime < latest.uptime) {
      enqueue(WriteKind::Stm32Restart, now, status);
    }
    if (changed) {
      enqueue(WriteKind::Status, now, status);
      urgent = true;
    }
    latest = status;
    haveStatus = true;
    heardAt = now;
  }

  void offline(uint64_t now) {
    if (!linkLive) return;
    linkLive = false;
    urgent = true;
    enqueue(WriteKind::LinkLost, now);
  }

  PendingWrite next(uint64_t now) {
    expire(now);
    const bool busy = linkLive && (latest.targetCount > 0 || strcmp(latest.alarm, "normal") != 0);
    const bool stateDue = urgent || now - lastStateAt >= (busy ? 500 : 2000);
    if (pending && (eventTurn || !stateDue)) {
      eventTurn = false;
      sendingEvent = true;
      PendingWrite write{};
      write.kind = events[0].kind;
      write.event = events[0];
      return write;
    }
    if (!stateDue) return {};
    urgent = false;
    lastStateAt = now;
    eventTurn = pending != 0;
    return {WriteKind::State, latest, haveStatus, linkLive, {}};
  }

  void done(WriteKind kind, bool ok) {
    if (kind == WriteKind::State) {
      if (!ok) urgent = true;
      return;
    }
    if (ok) remove(0);
    sendingEvent = false;
  }

 private:
  Status latest{};
  bool haveStatus = false;
  bool linkLive = false;
  bool urgent = true;
  bool eventTurn = false;
  bool sendingEvent = false;
  uint64_t heardAt = 0;
  uint64_t lastStateAt = 0;
  Event events[maxPending]{};
  size_t pending = 0;
  uint32_t nextCount = 0;

  void expire(uint64_t now) {
    if (linkLive && now - heardAt >= linkTimeoutMs) offline(now);
  }

  void enqueue(WriteKind kind, uint64_t now, const Status &status = {}) {
    if (pending == maxPending) {
      // A request in flight may already have reached Firebase. Retain its key.
      const size_t droppedIndex = sendingEvent ? 1 : 0;
      const uint32_t dropped = events[droppedIndex].dropped + 1;
      remove(droppedIndex);
      events[droppedIndex].dropped += dropped;
    }
    events[pending++] = {kind, status, ++nextCount, 0, now};
  }

  void remove(size_t index) {
    --pending;
    for (; index < pending; ++index) events[index] = events[index + 1];
  }
};

Bridge bridge;
portMUX_TYPE bridgeLock = portMUX_INITIALIZER_UNLOCKED;
bool firebaseEnabled = false;

void addStatus(JsonDocument &body, const Status &status) {
  body["seq"] = status.sequence;
  body["up"] = status.uptime;
  body["door"] = status.door;
  body["alarm"] = status.alarm;
  body["reason"] = status.reason;
  body["radar"] = status.radarLive ? "live" : "stale";
}

bool send(FirebaseTransport &transport, const char *boot, const PendingWrite &write) {
  JsonDocument body;
  body["v"] = 1;
  body["boot"] = boot;
  body["at"][".sv"] = "timestamp";
  if (write.kind == WriteKind::State) {
    body["link"] = write.linkLive ? "live" : "stale";
    if (write.haveStatus) {
      const Status &status = write.status;
      addStatus(body, status);
      if (status.radarLive) {
        body["n"] = status.targetCount;
        for (size_t i = 0; i < status.targetCount; ++i) {
          const TelemetryTarget &target = status.targets[i];
          constexpr const char *keys[] = {"T1", "T2", "T3"};
          JsonObject row = body["t"][keys[target.slot - 1]].to<JsonObject>();
          row["x"] = target.xMm;
          row["y"] = target.yMm;
          row["s"] = target.speedCmPerSecond;
        }
      }
    }
    return transport.put("state", body);
  }

  const Event &event = write.event;
  switch (event.kind) {
    case WriteKind::Status:
      body["type"] = "status";
      addStatus(body, event.status);
      break;
    case WriteKind::Stm32Restart:
      body["type"] = "stm32_restart";
      addStatus(body, event.status);
      break;
    case WriteKind::LinkLost:
      body["type"] = "link_lost";
      break;
    case WriteKind::LinkRestored:
      body["type"] = "link_restored";
      break;
    default:
      return false;
  }
  body["ageMs"] = nowMs() - event.createdAt;
  if (event.dropped) body["dropped"] = event.dropped;
  char path[26];
  snprintf(path, sizeof(path), "events/%s-%lu", boot, static_cast<unsigned long>(event.count));
  return transport.put(path, body);
}

void publish(void *argument) {
  auto &transport = *static_cast<FirebaseTransport *>(argument);
  char boot[9];
  snprintf(boot, sizeof(boot), "%08lx", static_cast<unsigned long>(esp_random()));
  bool timeStarted = false;
  bool online = false;
  bool reportedLinkLive = false;
  uint32_t retryDelay = 1000;
  uint64_t retryAt = 0;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(25));
    if (WiFi.status() != WL_CONNECTED) continue;
    if (!timeStarted) {
      configTime(0, 0, "time.google.com", "pool.ntp.org");
      timeStarted = true;
    }
    if (time(nullptr) < earliestValidClock || nowMs() < retryAt) continue;

    bool ok = transport.authenticate(nowMs());
    if (ok) {
      portENTER_CRITICAL(&bridgeLock);
      const PendingWrite write = bridge.next(nowMs());
      portEXIT_CRITICAL(&bridgeLock);
      if (write.kind == WriteKind::None) continue;
      ok = send(transport, boot, write);
      portENTER_CRITICAL(&bridgeLock);
      bridge.done(write.kind, ok);
      portEXIT_CRITICAL(&bridgeLock);
      if (ok && write.kind == WriteKind::State && write.linkLive != reportedLinkLive) {
        reportedLinkLive = write.linkLive;
        if (reportedLinkLive) {
          Serial.printf("Firebase: live state saved (STM32 seq=%lu)\n",
                        static_cast<unsigned long>(write.status.sequence));
        } else {
          Serial.println("Firebase: stale state saved");
        }
      }
    }

    if (ok) {
      if (!online) Serial.println("Firebase: publishing songjai-test");
      online = true;
      retryDelay = 1000;
    } else {
      Serial.printf("Firebase: request failed (%d), retry in %lu ms\n",
                    transport.lastCode(), static_cast<unsigned long>(retryDelay));
      online = false;
      retryAt = nowMs() + retryDelay;
      retryDelay = std::min<uint32_t>(retryDelay * 2U, 30000U);
    }
  }
}
}  // namespace

void startFirebase(const char *apiKey, const char *databaseUrl, const char *email, const char *password) {
  // Arduino HTTPClient logs its request URI at debug level, including the RTDB token.
#if ARDUHAL_LOG_LEVEL >= ARDUHAL_LOG_LEVEL_DEBUG
  Serial.println("Firebase: set Core Debug Level below Debug before enabling publishing");
  return;
#endif
  static FirebaseTransport transport(apiKey, databaseUrl, email, password);
  if (!transport.configured()) {
    Serial.println("Firebase: set the test-device configuration in secrets.h");
    return;
  }
  firebaseEnabled = xTaskCreate(publish, "songjai-firebase", 12288, &transport, 1, nullptr) == pdPASS;
  if (!firebaseEnabled) Serial.println("Firebase: worker could not start");
}

void acceptFirebaseTelemetry(const TelemetrySnapshot &snapshot) {
  if (!firebaseEnabled || !snapshot.includesSpeed) return;
  Status status{};
  status.sequence = snapshot.sequence;
  status.uptime = snapshot.uptimeMs;
  strcpy(status.door, snapshot.door);
  strcpy(status.reason, snapshot.reason);
  for (size_t i = 0; snapshot.alarm[i]; ++i) {
    status.alarm[i] = snapshot.alarm[i] + ('a' - 'A');
  }
  status.radarLive = strcmp(snapshot.radar, "live") == 0;
  status.targetCount = snapshot.targetCount;
  for (size_t i = 0; i < status.targetCount; ++i) status.targets[i] = snapshot.targets[i];
  portENTER_CRITICAL(&bridgeLock);
  bridge.accept(status, nowMs());
  portEXIT_CRITICAL(&bridgeLock);
}

void markFirebaseLinkOffline() {
  if (!firebaseEnabled) return;
  portENTER_CRITICAL(&bridgeLock);
  bridge.offline(nowMs());
  portEXIT_CRITICAL(&bridgeLock);
}
