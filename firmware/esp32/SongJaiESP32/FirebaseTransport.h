#pragma once

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>

class FirebaseTransport {
 public:
  FirebaseTransport(const char *apiKey, const char *databaseUrl, const char *email, const char *password);
  bool configured() const;
  bool authenticate(uint64_t now);
  bool put(const char *path, const JsonDocument &body);
  int lastCode() const { return lastCode_; }

 private:
  bool requestTokens(const String &url, const char *type, const String &body,
                     const char *idKey, const char *refreshKey, const char *expiryKey);

  String databaseUrl_;
  const char *apiKey_;
  const char *email_;
  const char *password_;
  NetworkClientSecure databaseClient_;
  HTTPClient databaseRequest_;
  String token_;
  String refreshToken_;
  uint64_t renewAt_ = 0;
  int lastCode_ = 0;
};
