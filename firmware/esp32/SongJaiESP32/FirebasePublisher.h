#pragma once

#include "Telemetry.h"

void startFirebase(const char *apiKey, const char *databaseUrl, const char *email, const char *password);
void acceptFirebaseTelemetry(const TelemetrySnapshot &snapshot);
void markFirebaseLinkOffline();
