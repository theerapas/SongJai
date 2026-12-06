#include "FirebaseTransport.h"
#include "FirebaseRoots.h"

#include <esp_timer.h>

namespace {
constexpr uint16_t requestTimeoutMs = 5000;

void configure(HTTPClient &http, NetworkClientSecure &client) {
  client.setCACert(firebaseRoots);
  client.setHandshakeTimeout(5);
  http.setConnectTimeout(requestTimeoutMs);
  http.setTimeout(requestTimeoutMs);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
}

bool urlSafe(const char *text, bool domain) {
  if (*text == '\0') return false;
  for (; *text; ++text) {
    const char ch = *text;
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
        (ch >= '0' && ch <= '9') || ch == '-' || ch == (domain ? '.' : '_')) continue;
    return false;
  }
  return true;
}

bool validIdToken(const char *text) {
  if (!*text) return false;
  for (; *text; ++text) {
    const char ch = *text;
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
        (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.') continue;
    return false;
  }
  return true;
}

String formValue(const String &value) {
  constexpr char hex[] = "0123456789ABCDEF";
  String result;
  result.reserve(value.length());
  for (size_t i = 0; i < value.length(); ++i) {
    const uint8_t ch = value[i];
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
        (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.' || ch == '~') {
      result += static_cast<char>(ch);
    } else {
      result += '%';
      result += hex[ch >> 4];
      result += hex[ch & 15];
    }
  }
  return result;
}
}  // namespace

FirebaseTransport::FirebaseTransport(const char *apiKey, const char *databaseUrl,
                                     const char *email, const char *password)
    : databaseUrl_(databaseUrl), apiKey_(apiKey), email_(email), password_(password) {
  if (databaseUrl_.endsWith("/")) databaseUrl_.remove(databaseUrl_.length() - 1);
  configure(databaseRequest_, databaseClient_);
  databaseRequest_.setReuse(true);
}

bool FirebaseTransport::configured() const {
  return urlSafe(apiKey_, false) && *email_ && *password_ &&
         databaseUrl_.startsWith("https://") && urlSafe(databaseUrl_.c_str() + 8, true) &&
         (databaseUrl_.endsWith(".firebasedatabase.app") || databaseUrl_.endsWith(".firebaseio.com"));
}

bool FirebaseTransport::authenticate(uint64_t now) {
  if (token_.length() && now < renewAt_) return true;
  if (refreshToken_.length()) {
    const String url = String("https://securetoken.googleapis.com/v1/token?key=") + apiKey_;
    const String body = String("grant_type=refresh_token&refresh_token=") + formValue(refreshToken_);
    if (requestTokens(url, "application/x-www-form-urlencoded", body, "id_token", "refresh_token", "expires_in")) {
      return true;
    }
    if (lastCode_ != 400 && lastCode_ != 401 && lastCode_ != 403) return false;
    refreshToken_.clear();
  }
  JsonDocument credentials;
  credentials["email"] = email_;
  credentials["password"] = password_;
  credentials["returnSecureToken"] = true;
  String body;
  serializeJson(credentials, body);
  const String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=") + apiKey_;
  return requestTokens(url, "application/json", body, "idToken", "refreshToken", "expiresIn");
}

bool FirebaseTransport::requestTokens(const String &url, const char *type, const String &body,
                                      const char *idKey, const char *refreshKey, const char *expiryKey) {
  NetworkClientSecure client;
  HTTPClient request;
  configure(request, client);
  if (!request.begin(client, url)) {
    lastCode_ = 0;
    return false;
  }
  request.addHeader("Content-Type", type);
  lastCode_ = request.POST(body);
  JsonDocument reply;
  if (lastCode_ != HTTP_CODE_OK) return false;
  if (deserializeJson(reply, request.getString())) {
    lastCode_ = 0;
    return false;
  }
  const char *token = reply[idKey] | "";
  const char *refreshToken = reply[refreshKey] | "";
  const char *expiry = reply[expiryKey] | "";
  char *end;
  const unsigned long seconds = strtoul(expiry, &end, 10);
  if (!validIdToken(token) || !*refreshToken || !*expiry || *end || seconds == 0 || seconds > 86400UL) {
    lastCode_ = 0;
    return false;
  }
  token_ = token;
  refreshToken_ = refreshToken;
  const uint32_t lifetimeMs = seconds * 1000UL;
  renewAt_ = esp_timer_get_time() / 1000 + max(lifetimeMs / 2, lifetimeMs > 300000 ? lifetimeMs - 300000U : 0U);
  return true;
}

bool FirebaseTransport::put(const char *path, const JsonDocument &body) {
  String payload;
  if (!serializeJson(body, payload)) {
    lastCode_ = 0;
    return false;
  }
  const String url = databaseUrl_ + "/devices/songjai-test/" + path + ".json?print=silent&auth=" + token_;
  if (!databaseRequest_.begin(databaseClient_, url)) {
    lastCode_ = 0;
    return false;
  }
  databaseRequest_.addHeader("Content-Type", "application/json");
  lastCode_ = databaseRequest_.PUT(payload);
  databaseRequest_.end();
  if (lastCode_ == HTTP_CODE_UNAUTHORIZED) token_.clear();
  return lastCode_ == HTTP_CODE_NO_CONTENT;
}
