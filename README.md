# SongJai

SongJai is an embedded security prototype that combines mmWave radar and a
magnetic door sensor. An STM32 decides the alarm state and drives an RGB LED
and buzzer. An ESP32-S3 relays telemetry to Firebase Realtime Database so a web
dashboard can show system status, radar targets, and alert history.

<p align="center">
  <img src="docs/prototype.jpg" width="30%" alt="Open prototype enclosure showing the wired boards and breadboard">
  <img src="docs/dashboard.png" width="64%" alt="3D security dashboard with radar targets and the alert history on adjacent monitors">
</p>

[Watch the project demo](https://youtu.be/jqAOLcbhp9c) · [Run the dashboard locally](#try-the-dashboard)

## How the alarm works

```mermaid
flowchart LR
    R[LD2450 radar] --> S[STM32F411]
    D[KY-003 door sensor] --> S
    S --> A[RGB LED and buzzer]
    S -->|UART| E[ESP32-S3]
    E --> F[Firebase]
    F --> W[Web dashboard]
```

**The alarm works offline.** During bench tests, opening the door still triggered the local alarm while the ESP32-S3 was resetting or the UART cable was disconnected. The dashboard depends on that connection for new readings.

## Try the dashboard

Install Node.js 24.12 or later in the 24.x series, then run these commands from the repository root.

```sh
cd web
npm ci
npm run dev
```

Open the local URL printed by Vite. The dashboard starts in browser simulation
mode and needs no hardware or Firebase account. Use **Settings → Simulation**
to switch scenarios or **Settings → Dashboard** to open the flat view. Drag to
look around the 3D room, then click an instrument to focus and click again to
inspect it.

From `web/`, run `npm test` for the dashboard checks and `npm run build` to
produce the static site in `web/dist/`.

## Bring up the hardware

### STM32

Import [the existing SongJaiSTM32 project](firmware/stm32/SongJaiSTM32/) into
STM32CubeIDE, then build and flash it to a NUCLEO-F411RE with ST-LINK. The
[CubeMX configuration](firmware/stm32/SongJaiSTM32/SongJaiSTM32.ioc) uses
STM32Cube FW_F4 V1.28.3.

| Signal | STM32 pin | Notes |
| --- | --- | --- |
| LD2450 radar TX | PC7 / D9 | USART6 RX, 256000 baud, 8N1 |
| KY-003 door sensor output | PB0 / A3 | Verify sensor voltage and magnet alignment |
| KY-016 red, green, blue | PB1, PB10, PB5 | Use suitable LED current limiting |
| Buzzer control | PA8 / D7 | Size the drive circuit for your sounder |
| Telemetry to ESP32-S3 | PA9 / D8 | USART1 TX, 115200 baud, 8N1 |

The table lists signal connections. Use the module specifications for power,
logic levels, current limits, and grounding. The resistor-limited buzzer
bench trial produced audible output with 470 Ω in series. GPIO current
remains unmeasured.

An open door triggers Critical (red). When the door is closed, fresh radar
data with movement gives Warning (yellow), fresh data without movement gives
Normal (green), and stale radar gives Unknown (blue). The board boots with
sound muted. The blue USER button toggles the buzzer. All local sensing and
alarms run independently of Wi-Fi and Firebase.

### ESP32-S3

Open [SongJaiESP32.ino](firmware/esp32/SongJaiESP32/SongJaiESP32.ino) in Arduino
IDE. Select **ESP32S3 Dev Module** with Espressif Arduino core **3.3.12** and
install **ArduinoJson 7.4.3**. For the YD-ESP32-23 N16R8 used here, select
16 MB QIO flash, OPI PSRAM, **Hardware CDC and JTAG** for USB Mode, and
**Enabled** for USB CDC On Boot. Keep Core Debug Level at **None**.

Connect STM32 PA9 to the ESP32-S3 header marked `18` and connect ground to
ground. Power each board through its own USB cable. Upload over the ESP32-S3
native USB connector and open Serial Monitor at 115200 to check decoded
telemetry. The empty configuration can be used for the UART bench test.

## Connect live telemetry

1. In your Firebase project, create a locked Realtime Database and enable
   email/password authentication. Create separate accounts for the ESP32 test
   publisher and each dashboard viewer. Create a separate publisher account
   for `songjai-1` if you plan to use that path.
2. In the Firebase console, apply [the database rules](firebase/database.rules.json)
   with your test publisher's UID substituted for `TEST_DEVICE_UID`. Use your
   own `DEVICE_UID` for the separate `songjai-1` publisher, or leave that
   placeholder in place if unused. Set `viewers/<viewer UID>` to boolean
   `true` for each authorized viewer.
3. Copy [secrets.example.h](firmware/esp32/SongJaiESP32/secrets.example.h)
   to `secrets.h` in the same folder. Enter your Wi-Fi settings, Firebase Web
   API key and database URL, and test publisher login. Upload the sketch. The
   firmware publishes to `songjai-test`.
4. Copy [web/.env.example](web/.env.example) to `web/.env.local`. Set
   `VITE_DATA_SOURCE=firebase`, keep `VITE_SONGJAI_DEVICE=songjai-test`, and
   fill in your Firebase web app settings. Restart Vite and sign in as a viewer.

Keep Wi-Fi and Firebase account passwords in the ignored local files. For
local Firebase rules and integration tests, install Java and web dependencies,
then run `npm ci` and `npm test` from `firebase/`. Those tests use local
emulators with a demo project.

## Team and contributions

The name SongJai comes from two Thai words, Song (ส่อง) meaning “to look” or “to peek” and Jai (ใจ) meaning “heart”.

- **Theerapas Apinankul** developed the STM32 firmware, integrated the sensors
  and local outputs, and implemented the alarm logic and UART telemetry.
- **Thanat Srijaratkul** developed the ESP32-S3 gateway and set up Firebase
  telemetry, authentication, and database security rules.
- **Thanakrit Weeraphatiwat** developed the web dashboard, including the 3D room,
  flat view, simulator, and live telemetry display.
