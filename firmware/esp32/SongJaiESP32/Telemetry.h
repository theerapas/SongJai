#ifndef SONGJAI_TELEMETRY_H
#define SONGJAI_TELEMETRY_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

struct TelemetryTarget {
  uint32_t slot;
  int xMm;
  int yMm;
  int speedCmPerSecond;
};

struct TelemetrySnapshot {
  uint32_t sequence;
  uint32_t uptimeMs;
  const char *door;
  const char *alarm;
  const char *reason;
  const char *radar;
  uint32_t targetCount;
  bool includesSpeed;
  TelemetryTarget targets[3];
};

class TelemetryParser {
 public:
  enum class Result { Pending, Rejected, Accepted };

  // Text fields in an accepted snapshot are valid until the next input byte.
  Result push(char byte, TelemetrySnapshot &snapshot) {
    if (byte == '$') {
      bool interrupted = used_ != 0;
      line_[0] = byte;
      used_ = 1;
      return interrupted ? Result::Rejected : Result::Pending;
    }
    if (used_ == 0) {
      return Result::Pending;
    }
    if (byte == '\n') {
      line_[used_] = '\0';
      reset();
      return parse(snapshot) ? Result::Accepted : Result::Rejected;
    }
    if (used_ >= sizeof(line_) - 1 || byte < ' ' || byte > '~') {
      reset();
      return Result::Rejected;
    }
    line_[used_++] = byte;
    return Result::Pending;
  }

  void reset() { used_ = 0; }

 private:
  // Up to 160 bytes on the wire, including '$' and LF. LF becomes a NUL.
  char line_[160];
  size_t used_ = 0;

  static uint16_t crc16(const char *begin, const char *end) {
    uint16_t crc = 0xFFFF;
    while (begin != end) {
      crc ^= static_cast<uint16_t>(*begin++) << 8;
      for (unsigned int bit = 0; bit < 8; ++bit) {
        crc = static_cast<uint16_t>((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0));
      }
    }
    return crc;
  }

  static bool parseUnsigned(const char *text, uint32_t &value) {
    if (*text == '\0') {
      return false;
    }
    value = 0;
    for (; *text != '\0'; ++text) {
      if (*text < '0' || *text > '9') {
        return false;
      }
      uint32_t digit = *text - '0';
      if (value > (UINT32_MAX - digit) / 10U) {
        return false;
      }
      value = value * 10U + digit;
    }
    return true;
  }

  static bool parseCoordinate(const char *text, int &coordinate) {
    bool negative = *text == '-';
    uint32_t magnitude;
    if (!parseUnsigned(text + negative, magnitude) || magnitude > 32767U) {
      return false;
    }
    coordinate = static_cast<int>(magnitude);
    if (negative) {
      coordinate = -coordinate;
    }
    return true;
  }

  bool parse(TelemetrySnapshot &snapshot) {
    char *payload = line_ + 1;
    char *checksum = strchr(payload, '*');
    if (checksum == nullptr || strlen(checksum + 1) != 4) {
      return false;
    }
    uint16_t expected = 0;
    for (const char *digit = checksum + 1; *digit != '\0'; ++digit) {
      expected <<= 4;
      if (*digit >= '0' && *digit <= '9') {
        expected |= *digit - '0';
      } else if (*digit >= 'A' && *digit <= 'F') {
        expected |= *digit - 'A' + 10;
      } else {
        return false;
      }
    }
    if (crc16(payload, checksum) != expected) {
      return false;
    }
    *checksum = '\0';

    constexpr size_t baseFields = 8;
    char *fields[baseFields + 3 * 4] = {payload};
    size_t fieldCount = 1;
    for (char *cursor = payload; *cursor != '\0'; ++cursor) {
      if (*cursor == ',') {
        if (fieldCount == sizeof(fields) / sizeof(fields[0])) {
          return false;
        }
        *cursor = '\0';
        fields[fieldCount++] = cursor + 1;
      }
    }
    snapshot.includesSpeed = strcmp(fields[0], "SJ2") == 0;
    const size_t targetFields = snapshot.includesSpeed ? 4 : 3;
    if (fieldCount < baseFields || (!snapshot.includesSpeed && strcmp(fields[0], "SJ1") != 0) ||
        !parseUnsigned(fields[1], snapshot.sequence) ||
        !parseUnsigned(fields[2], snapshot.uptimeMs) ||
        !parseUnsigned(fields[7], snapshot.targetCount) || snapshot.targetCount > 3 ||
        fieldCount != baseFields + targetFields * snapshot.targetCount) {
      return false;
    }

    snapshot.door = fields[3];
    snapshot.alarm = fields[4];
    snapshot.reason = fields[5];
    snapshot.radar = fields[6];
    bool live = strcmp(snapshot.radar, "live") == 0;
    if ((!live && (strcmp(snapshot.radar, "stale") != 0 || snapshot.targetCount != 0)) ||
        (strcmp(snapshot.door, "open") != 0 && strcmp(snapshot.door, "closed") != 0) ||
        !validAlarm(snapshot)) {
      return false;
    }

    uint32_t previousSlot = 0;
    for (size_t i = 0; i < snapshot.targetCount; ++i) {
      size_t field = baseFields + targetFields * i;
      TelemetryTarget &target = snapshot.targets[i];
      if (!parseUnsigned(fields[field], target.slot) || target.slot <= previousSlot || target.slot > 3 ||
          !parseCoordinate(fields[field + 1], target.xMm) ||
          !parseCoordinate(fields[field + 2], target.yMm) ||
          (snapshot.includesSpeed && !parseCoordinate(fields[field + 3], target.speedCmPerSecond))) {
        return false;
      }
      previousSlot = target.slot;
    }
    return true;
  }

  static bool validAlarm(const TelemetrySnapshot &snapshot) {
    return (strcmp(snapshot.alarm, "NORMAL") == 0 && strcmp(snapshot.reason, "clear") == 0) ||
           (strcmp(snapshot.alarm, "WARNING") == 0 && strcmp(snapshot.reason, "movement") == 0) ||
           (strcmp(snapshot.alarm, "UNKNOWN") == 0 && strcmp(snapshot.reason, "radar_stale") == 0) ||
           (strcmp(snapshot.alarm, "CRITICAL") == 0 &&
            (strcmp(snapshot.reason, "door_open") == 0 || strcmp(snapshot.reason, "restricted_depth") == 0));
  }
};

#endif
