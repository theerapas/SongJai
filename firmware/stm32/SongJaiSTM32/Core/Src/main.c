/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file           : main.c
  * @brief          : Main program body
  ******************************************************************************
  * @attention
  *
  * Copyright (c) 2026 STMicroelectronics.
  * All rights reserved.
  *
  * This software is licensed under terms that can be found in the LICENSE file
  * in the root directory of this software component.
  * If no LICENSE file comes with this software, it is provided AS-IS.
  *
  ******************************************************************************
  */
/* USER CODE END Header */
/* Includes ------------------------------------------------------------------*/
#include "main.h"

/* Private includes ----------------------------------------------------------*/
/* USER CODE BEGIN Includes */
#include <stdio.h>
#include <stdbool.h>
#include <string.h>

/* USER CODE END Includes */

/* Private typedef -----------------------------------------------------------*/
/* USER CODE BEGIN PTD */

/* USER CODE END PTD */

/* Private define ------------------------------------------------------------*/
/* USER CODE BEGIN PD */
/* Use the radar/Hall diagnostic and, optionally, the integrated alarm bench mode. */
#ifndef BRINGUP_RADAR_TEST
#define BRINGUP_RADAR_TEST 1
#endif
#ifndef BRINGUP_ALARM_TEST
#define BRINGUP_ALARM_TEST BRINGUP_RADAR_TEST
#endif
#if BRINGUP_RADAR_TEST && BRINGUP_ALARM_TEST
/* Test-only positive Y depth in mm. Leave at 0 until the radar is mapped. */
#ifndef BENCH_RESTRICTED_DEPTH_MM
#define BENCH_RESTRICTED_DEPTH_MM 0
#endif
#define INPUT_DEBOUNCE_MS 30U
#define RADAR_STALE_MS 500U
#define BUZZER_PERIOD_MS 2000U
#define BUZZER_PULSE_MS 200U
#define TELEMETRY_BAUD 115200U
#define TELEMETRY_HEARTBEAT_MS 500U
#define TELEMETRY_MAX_FRAME_BYTES 160U
#endif
#if BRINGUP_RADAR_TEST
#define RADAR_BAUD 256000U
#define RADAR_TARGET_COUNT 3U
#define RADAR_TARGET_BYTES 8U
#define RADAR_FRAME_BYTES 30U
#define RADAR_SAMPLE_BYTES 8U
#define RADAR_DIAGNOSTIC_INTERVAL_MS 500U
#endif

/* 1: finite GPIO buzzer bench test; 0: previously verified Hall/RGB test.
   Buzzer wiring for this trial: PA8 -> 470 ohm -> S, and - -> GND. */
#ifndef BRINGUP_BUZZER_GPIO_TEST
#define BRINGUP_BUZZER_GPIO_TEST 1
#endif
/* USER CODE END PD */

/* Private macro -------------------------------------------------------------*/
/* USER CODE BEGIN PM */

/* USER CODE END PM */

/* Private variables ---------------------------------------------------------*/
UART_HandleTypeDef huart2;

/* USER CODE BEGIN PV */
#if BRINGUP_RADAR_TEST
static UART_HandleTypeDef radar_uart;
/* 8-bit indices wrap around this ring. The ISR writes head, main writes tail. */
static volatile uint8_t radar_rx[256];
static volatile uint8_t radar_rx_head;
static volatile uint8_t radar_rx_tail;
static volatile uint32_t radar_rx_bytes;
static volatile uint32_t radar_rx_drops;
static const uint8_t radar_header[] = {0xAA, 0xFF, 0x03, 0x00};
static uint8_t radar_frame[RADAR_FRAME_BYTES];
static uint8_t radar_frame_used;
static uint8_t radar_latest[RADAR_FRAME_BYTES];
static uint32_t radar_frame_count;
static const uint8_t empty_target[RADAR_TARGET_BYTES] = {0};
#if BRINGUP_ALARM_TEST
typedef struct
{
  GPIO_PinState raw;
  GPIO_PinState stable;
  uint32_t changed_ms;
} BenchInput;

static BenchInput door_input;
static BenchInput buzzer_button;
static bool buzzer_enabled;
static bool radar_fresh;
static uint32_t radar_last_frame_ms;
static UART_HandleTypeDef telemetry_uart;
static bool telemetry_ready;
/* The UART interrupt owns this buffer until the transmission completes. */
static uint8_t telemetry_frame[TELEMETRY_MAX_FRAME_BYTES + 1U];
#endif
#elif BRINGUP_BUZZER_GPIO_TEST
static uint32_t buzzer_test_started_ms;
static uint8_t buzzer_test_message[] = "SongJai GPIO buzzer test: five 200 ms pulses\r\n";
#else
static uint8_t hall_detected_message[] = "SongJai Hall: magnet detected (PB0 LOW)\r\n";
static uint8_t hall_absent_message[] = "SongJai Hall: no magnet detected (PB0 HIGH)\r\n";
static GPIO_PinState hall_last_reported;
static uint8_t hall_has_reported = 0;
#endif
/* USER CODE END PV */

/* Private function prototypes -----------------------------------------------*/
void SystemClock_Config(void);
static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);
/* USER CODE BEGIN PFP */

/* USER CODE END PFP */

/* Private user code ---------------------------------------------------------*/
/* USER CODE BEGIN 0 */
#if BRINGUP_RADAR_TEST
static void radar_log(const char *line)
{
  /* Console writes are bounded and the radar RX interrupt stays enabled. */
  HAL_UART_Transmit(&huart2, (const uint8_t *)line, (uint16_t)strlen(line), 20U);
}

static void radar_init(void)
{
  const uint32_t reset_mask = RCC_CSR_BORRSTF | RCC_CSR_PINRSTF | RCC_CSR_PORRSTF |
                              RCC_CSR_SFTRSTF | RCC_CSR_IWDGRSTF | RCC_CSR_WWDGRSTF |
                              RCC_CSR_LPWRRSTF;
  uint32_t reset_flags = RCC->CSR & reset_mask;
  __HAL_RCC_CLEAR_RESET_FLAGS();
  char boot_line[96];
  snprintf(boot_line, sizeof(boot_line),
           "SongJai LD2450 boot: D9 (USART6 RX) at %lu baud, reset flags=0x%08lX\r\n",
           (unsigned long)RADAR_BAUD, (unsigned long)reset_flags);
  radar_log(boot_line);

  GPIO_InitTypeDef rx_pin = {0};
  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_USART6_CLK_ENABLE();
  rx_pin.Pin = GPIO_PIN_7; /* NUCLEO-F411RE Arduino D9 */
  rx_pin.Mode = GPIO_MODE_AF_PP;
  rx_pin.Pull = GPIO_PULLUP;
  rx_pin.Alternate = GPIO_AF8_USART6;
  HAL_GPIO_Init(GPIOC, &rx_pin);

  radar_uart.Instance = USART6;
  radar_uart.Init.BaudRate = RADAR_BAUD;
  radar_uart.Init.WordLength = UART_WORDLENGTH_8B;
  radar_uart.Init.StopBits = UART_STOPBITS_1;
  radar_uart.Init.Parity = UART_PARITY_NONE;
  radar_uart.Init.Mode = UART_MODE_RX;
  radar_uart.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  radar_uart.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&radar_uart) != HAL_OK)
  {
    radar_log("Radar: USART6 initialization failed\r\n");
    Error_Handler();
  }
  HAL_NVIC_SetPriority(USART6_IRQn, 5, 0);
  SET_BIT(USART6->CR3, USART_CR3_EIE);
  __HAL_UART_ENABLE_IT(&radar_uart, UART_IT_RXNE);
  HAL_NVIC_EnableIRQ(USART6_IRQn);
}

void USART6_IRQHandler(void)
{
  const uint32_t error_flags = USART_SR_ORE | USART_SR_NE | USART_SR_FE;
  uint32_t status = USART6->SR;
  if ((status & (USART_SR_RXNE | error_flags)) != 0U)
  {
    /* On STM32F411, reading SR then DR clears RXNE and receive error flags. */
    uint8_t byte = (uint8_t)USART6->DR;
    if ((status & USART_SR_RXNE) != 0U)
    {
      radar_rx_bytes++;
    }
    uint8_t next = (uint8_t)(radar_rx_head + 1U);
    if ((status & error_flags) != 0U || next == radar_rx_tail)
    {
      radar_rx_drops++;
    }
    else
    {
      radar_rx[radar_rx_head] = byte;
      radar_rx_head = next;
    }
  }
}

static void radar_parse_byte(uint8_t byte)
{
  if (radar_frame_used < sizeof(radar_header) && byte != radar_header[radar_frame_used])
  {
    /* The first header byte cannot also appear later in the header. */
    radar_frame_used = byte == radar_header[0] ? 1U : 0U;
    return;
  }
  radar_frame[radar_frame_used++] = byte;
  if (radar_frame_used < RADAR_FRAME_BYTES)
  {
    return;
  }
  radar_frame_used = 0;
  if (radar_frame[RADAR_FRAME_BYTES - 2U] == 0x55 && radar_frame[RADAR_FRAME_BYTES - 1U] == 0xCC)
  {
    memcpy(radar_latest, radar_frame, sizeof(radar_latest));
    radar_frame_count++;
#if BRINGUP_ALARM_TEST
    radar_last_frame_ms = HAL_GetTick();
    radar_fresh = true;
#endif
    return;
  }
  /* A truncated report may already contain the start of the next report. */
  for (uint8_t offset = 1; offset < RADAR_FRAME_BYTES; ++offset)
  {
    uint8_t remaining = RADAR_FRAME_BYTES - offset;
    size_t prefix = remaining < sizeof(radar_header) ? remaining : sizeof(radar_header);
    if (memcmp(&radar_frame[offset], radar_header, prefix) == 0)
    {
      memmove(radar_frame, &radar_frame[offset], remaining);
      radar_frame_used = remaining;
      break;
    }
  }
}

static int radar_signed_value(const uint8_t *field)
{
  uint16_t encoded = (uint16_t)field[0] | ((uint16_t)field[1] << 8);
  int magnitude = encoded & 0x7FFF;
  return (encoded & 0x8000) != 0U ? magnitude : -magnitude;
}

#if BRINGUP_ALARM_TEST
static void telemetry_init(void)
{
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_USART1_CLK_ENABLE();

  GPIO_InitTypeDef tx_pin = {0};
  tx_pin.Pin = GPIO_PIN_9; /* NUCLEO-F411RE Arduino D8 */
  tx_pin.Mode = GPIO_MODE_AF_PP;
  tx_pin.Alternate = GPIO_AF7_USART1;
  HAL_GPIO_Init(GPIOA, &tx_pin);

  telemetry_uart.Instance = USART1;
  telemetry_uart.Init.BaudRate = TELEMETRY_BAUD;
  telemetry_uart.Init.WordLength = UART_WORDLENGTH_8B;
  telemetry_uart.Init.StopBits = UART_STOPBITS_1;
  telemetry_uart.Init.Parity = UART_PARITY_NONE;
  telemetry_uart.Init.Mode = UART_MODE_TX;
  telemetry_uart.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  telemetry_uart.Init.OverSampling = UART_OVERSAMPLING_16;
  telemetry_ready = HAL_UART_Init(&telemetry_uart) == HAL_OK;
  if (telemetry_ready)
  {
    HAL_NVIC_SetPriority(USART1_IRQn, 6, 0); /* Radar RX has priority 5. */
    HAL_NVIC_EnableIRQ(USART1_IRQn);
  }
  else
  {
    radar_log("Telemetry: USART1 initialization failed\r\n");
  }
}

void USART1_IRQHandler(void)
{
  HAL_UART_IRQHandler(&telemetry_uart);
}

static uint16_t telemetry_crc16(const uint8_t *payload, size_t length)
{
  uint16_t crc = 0xFFFFU;
  while (length-- != 0U)
  {
    crc ^= (uint16_t)*payload++ << 8;
    for (unsigned int bit = 0; bit < 8U; ++bit)
    {
      uint16_t polynomial = (crc & 0x8000U) != 0U ? 0x1021U : 0U;
      crc = (uint16_t)((crc << 1) ^ polynomial);
    }
  }
  return crc;
}

static void telemetry_poll(uint32_t now, bool door_open, const char *state, const char *reason)
{
  static uint32_t sequence;
  static uint32_t last_send_ms;
  static uint32_t last_radar_count;
  static const char *last_reason;
  static bool last_door_open;
  static bool last_fresh;
  if (!telemetry_ready || HAL_UART_GetState(&telemetry_uart) != HAL_UART_STATE_READY)
  {
    return;
  }
  if (last_reason != NULL && strcmp(last_reason, reason) == 0 && last_door_open == door_open &&
      last_fresh == radar_fresh && last_radar_count == radar_frame_count &&
      now - last_send_ms < TELEMETRY_HEARTBEAT_MS)
  {
    return;
  }

  const uint8_t *targets[RADAR_TARGET_COUNT] = {0};
  unsigned int count = 0;
  if (radar_fresh)
  {
    for (unsigned int slot = 0; slot < RADAR_TARGET_COUNT; ++slot)
    {
      const uint8_t *target = &radar_latest[sizeof(radar_header) + slot * RADAR_TARGET_BYTES];
      if (memcmp(target, empty_target, sizeof(empty_target)) != 0)
      {
        targets[slot] = target;
        count++;
      }
    }
  }

  char *line = (char *)telemetry_frame;
  int length = snprintf(line, sizeof(telemetry_frame), "$SJ2,%lu,%lu,%s,%s,%s,%s,%u",
                        (unsigned long)sequence, (unsigned long)now, door_open ? "open" : "closed",
                        state, reason, radar_fresh ? "live" : "stale", count);
  if (length < 0 || (size_t)length >= sizeof(telemetry_frame))
  {
    return;
  }
  for (unsigned int slot = 0; slot < RADAR_TARGET_COUNT; ++slot)
  {
    const uint8_t *target = targets[slot];
    if (target != NULL)
    {
      size_t space = sizeof(telemetry_frame) - (size_t)length;
      int appended = snprintf(line + length, space, ",%u,%d,%d,%d", slot + 1U,
                              radar_signed_value(target), radar_signed_value(target + 2),
                              radar_signed_value(target + 4));
      if (appended < 0 || (size_t)appended >= space)
      {
        return;
      }
      length += appended;
    }
  }
  uint16_t crc = telemetry_crc16(telemetry_frame + 1, (size_t)length - 1U);
  if ((size_t)length + sizeof("*0000\n") > sizeof(telemetry_frame))
  {
    return;
  }
  length += snprintf(line + length, sizeof(telemetry_frame) - (size_t)length, "*%04X\n", (unsigned int)crc);
  if (HAL_UART_Transmit_IT(&telemetry_uart, telemetry_frame, (uint16_t)length) == HAL_OK)
  {
    sequence++;
    last_send_ms = now;
    last_radar_count = radar_frame_count;
    last_reason = reason;
    last_door_open = door_open;
    last_fresh = radar_fresh;
  }
}

static bool bench_input_changed(BenchInput *input, GPIO_PinState sample, uint32_t now)
{
  if (sample != input->raw)
  {
    input->raw = sample;
    input->changed_ms = now;
  }
  if (input->stable != input->raw && now - input->changed_ms >= INPUT_DEBOUNCE_MS)
  {
    input->stable = input->raw;
    return true;
  }
  return false;
}

static void alarm_bench_init(void)
{
  GPIO_PinState door = HAL_GPIO_ReadPin(HALL_SENSOR_GPIO_Port, HALL_SENSOR_Pin);
  GPIO_PinState button = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin);
  uint32_t now = HAL_GetTick();
  door_input = (BenchInput){door, door, now};
  buzzer_button = (BenchInput){button, button, now};
  radar_log("Alarm bench: buzzer muted. Press blue USER to toggle sound.\r\n");
}

static void alarm_bench_poll(uint32_t now)
{
  static const char *last_reason;
  static bool last_radar_fresh;
  static bool buzzer_cycle_active;
  static uint32_t buzzer_cycle_ms;
  GPIO_PinState button = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin);
  bool sound_changed = bench_input_changed(&buzzer_button, button, now) &&
                       buzzer_button.stable == GPIO_PIN_RESET;
  if (sound_changed)
  {
    buzzer_enabled = !buzzer_enabled;
  }
  bench_input_changed(&door_input, HAL_GPIO_ReadPin(HALL_SENSOR_GPIO_Port, HALL_SENSOR_Pin), now);
  if (radar_fresh && now - radar_last_frame_ms >= RADAR_STALE_MS)
  {
    radar_fresh = false;
  }

  bool moving = false;
  bool restricted = false;
  if (radar_fresh)
  {
    for (unsigned int slot = 0; slot < RADAR_TARGET_COUNT; ++slot)
    {
      const uint8_t *target = &radar_latest[sizeof(radar_header) + slot * RADAR_TARGET_BYTES];
      int depth_mm = radar_signed_value(target + 2);
      restricted |= depth_mm > 0 && depth_mm <= BENCH_RESTRICTED_DEPTH_MM;
      moving |= radar_signed_value(target + 4) != 0;
    }
  }

  bool door_open = door_input.stable == GPIO_PIN_SET;
  bool critical = door_open || restricted;
  bool warning = moving && !critical;
  bool normal = radar_fresh && !warning && !critical;
  bool sound_active = buzzer_enabled && critical;
  if (sound_active && (!buzzer_cycle_active || now - buzzer_cycle_ms >= BUZZER_PERIOD_MS))
  {
    buzzer_cycle_ms = now;
  }
  buzzer_cycle_active = sound_active;

  HAL_GPIO_WritePin(BUZZER_CTRL_GPIO_Port, BUZZER_CTRL_Pin,
                   sound_active && now - buzzer_cycle_ms < BUZZER_PULSE_MS ? GPIO_PIN_SET : GPIO_PIN_RESET);
  HAL_GPIO_WritePin(RGB_RED_GPIO_Port, RGB_RED_Pin, critical || warning ? GPIO_PIN_SET : GPIO_PIN_RESET);
  HAL_GPIO_WritePin(RGB_GREEN_GPIO_Port, RGB_GREEN_Pin, normal || warning ? GPIO_PIN_SET : GPIO_PIN_RESET);
  HAL_GPIO_WritePin(RGB_BLUE_GPIO_Port, RGB_BLUE_Pin, !radar_fresh && !critical ? GPIO_PIN_SET : GPIO_PIN_RESET);

  const char *state = critical ? "CRITICAL" : warning ? "WARNING" : normal ? "NORMAL" : "UNKNOWN";
  const char *reason = door_open ? "door_open" :
                       restricted ? "restricted_depth" :
                       warning ? "movement" :
                       normal ? "clear" : "radar_stale";
  telemetry_poll(now, door_open, state, reason);
  if (last_reason == NULL || strcmp(last_reason, reason) != 0 ||
      last_radar_fresh != radar_fresh || sound_changed)
  {
    char line[112];
    snprintf(line, sizeof(line), "Alarm: %s reason=%s door=%s radar=%s buzzer=%s\r\n",
             state, reason, door_open ? "open" : "closed",
             radar_fresh ? "live" : "stale", buzzer_enabled ? "enabled" : "muted");
    radar_log(line);
    last_reason = reason;
    last_radar_fresh = radar_fresh;
  }
}
#endif

static void radar_log_sample(const uint8_t *bytes, uint8_t count)
{
  static const char hex[] = "0123456789ABCDEF";
  char line[sizeof("Radar RX sample:") + RADAR_SAMPLE_BYTES * 3U + 2U] = "Radar RX sample:";
  char *cursor = line + strlen(line);
  for (uint8_t i = 0; i < count; ++i)
  {
    *cursor++ = ' ';
    *cursor++ = hex[bytes[i] >> 4];
    *cursor++ = hex[bytes[i] & 0x0F];
  }
  memcpy(cursor, "\r\n", sizeof("\r\n"));
  radar_log(line);
}

static void radar_report(uint32_t now, uint32_t frames_received, uint32_t bytes_received, uint32_t drops)
{
  /* Report the raw Hall level even when radar data is unavailable. */
  GPIO_PinState hall_signal = HAL_GPIO_ReadPin(HALL_SENSOR_GPIO_Port, HALL_SENSOR_Pin);
  const char *hall_level = hall_signal == GPIO_PIN_RESET ? "LOW" : "HIGH";
  char line[112];
  if (frames_received == 0U)
  {
    snprintf(line, sizeof(line), "Radar: no valid frames (RX bytes=%lu, drops=%lu) uptime=%lu ms hall_pb0=%s\r\n",
             (unsigned long)bytes_received, (unsigned long)drops, (unsigned long)now, hall_level);
    radar_log(line);
    return;
  }

  unsigned int targets = 0;
  for (unsigned int slot = 0; slot < RADAR_TARGET_COUNT; ++slot)
  {
    const uint8_t *target = &radar_latest[sizeof(radar_header) + slot * RADAR_TARGET_BYTES];
    if (memcmp(target, empty_target, sizeof(empty_target)) != 0)
    {
      targets++;
      snprintf(line, sizeof(line), "  T%u: x=%d mm, y=%d mm, speed=%d cm/s\r\n",
               slot + 1U, radar_signed_value(target), radar_signed_value(target + 2),
               radar_signed_value(target + 4));
      radar_log(line);
    }
  }
  snprintf(line, sizeof(line), "Radar: frames=%lu targets=%u RX bytes=%lu drops=%lu hall_pb0=%s\r\n",
           (unsigned long)frames_received, targets, (unsigned long)bytes_received,
           (unsigned long)drops, hall_level);
  radar_log(line);
}

static void radar_poll(void)
{
  static uint32_t handled_drops;
  static uint32_t last_heartbeat_ms;
  static uint32_t last_report_ms;
  static uint32_t last_report_frames;
  static uint32_t last_report_bytes;
  static uint32_t last_report_drops;
  static uint8_t sample[RADAR_SAMPLE_BYTES];
  static uint8_t sample_count;
  uint8_t end = radar_rx_head;
  uint32_t drops = radar_rx_drops;
  if (drops != handled_drops)
  {
    /* Flush the snapshot on a gap so the parser cannot splice across it. */
    radar_rx_tail = end;
    radar_frame_used = 0;
    handled_drops = drops;
  }
  while (radar_rx_tail != end)
  {
    uint8_t byte = radar_rx[radar_rx_tail];
    radar_rx_tail++;
    if (sample_count < sizeof(sample))
    {
      sample[sample_count++] = byte;
    }
    radar_parse_byte(byte);
  }

  uint32_t now = HAL_GetTick();
#if BRINGUP_ALARM_TEST
  alarm_bench_poll(now);
#endif
  if (now - last_heartbeat_ms >= RADAR_DIAGNOSTIC_INTERVAL_MS)
  {
    HAL_GPIO_TogglePin(STATUS_LED_GPIO_Port, STATUS_LED_Pin);
    last_heartbeat_ms = now;
  }

  uint32_t frames = radar_frame_count - last_report_frames;
  /* Send new positions promptly. If several frames were queued, report the
     latest and retain the full frame count in the diagnostic summary. */
  if (frames != 0U || now - last_report_ms >= RADAR_DIAGNOSTIC_INTERVAL_MS)
  {
    uint32_t bytes = radar_rx_bytes;
    radar_report(now, frames, bytes - last_report_bytes, drops - last_report_drops);
    if (frames == 0U && sample_count != 0U)
    {
      radar_log_sample(sample, sample_count);
    }
    sample_count = 0U;
    last_report_bytes = bytes;
    last_report_drops = drops;
    last_report_frames = radar_frame_count;
    last_report_ms = now;
  }
}
#endif

/* USER CODE END 0 */

/**
  * @brief  The application entry point.
  * @retval int
  */
int main(void)
{

  /* USER CODE BEGIN 1 */

  /* USER CODE END 1 */

  /* MCU Configuration--------------------------------------------------------*/

  /* Reset of all peripherals, Initializes the Flash interface and the Systick. */
  HAL_Init();

  /* USER CODE BEGIN Init */

  /* USER CODE END Init */

  /* Configure the system clock */
  SystemClock_Config();

  /* USER CODE BEGIN SysInit */

  /* USER CODE END SysInit */

  /* Initialize all configured peripherals */
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  /* USER CODE BEGIN 2 */
#if BRINGUP_RADAR_TEST
  radar_init();
#if BRINGUP_ALARM_TEST
  alarm_bench_init();
  telemetry_init();
#endif
#elif BRINGUP_BUZZER_GPIO_TEST
  HAL_UART_Transmit(&huart2, buzzer_test_message, sizeof(buzzer_test_message) - 1, 100);
  buzzer_test_started_ms = HAL_GetTick();
#endif
  /* USER CODE END 2 */

  /* Infinite loop */
  /* USER CODE BEGIN WHILE */
  while (1)
  {
    /* USER CODE END WHILE */

    /* USER CODE BEGIN 3 */
#if BRINGUP_RADAR_TEST
    radar_poll();
#else
#if BRINGUP_BUZZER_GPIO_TEST
    /* Bench only: five short pulses, then stay off for the rest of this run.
       The external series resistor bounds current; pulse timing alone does not. */
    static uint8_t buzzer_test_done = 0;
    uint32_t elapsed_ms = HAL_GetTick() - buzzer_test_started_ms;
    if (elapsed_ms >= 10000U)
    {
      buzzer_test_done = 1;
    }
    uint8_t buzzer_on = !buzzer_test_done && ((elapsed_ms % 2000U) < 200U);

    HAL_GPIO_WritePin(BUZZER_CTRL_GPIO_Port, BUZZER_CTRL_Pin,
                     buzzer_on ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_GPIO_WritePin(STATUS_LED_GPIO_Port, STATUS_LED_Pin,
                     buzzer_on ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_GPIO_WritePin(RGB_RED_GPIO_Port, RGB_RED_Pin,
                     buzzer_on ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_GPIO_WritePin(RGB_GREEN_GPIO_Port, RGB_GREEN_Pin,
                     buzzer_on ? GPIO_PIN_RESET : GPIO_PIN_SET);
    HAL_GPIO_WritePin(RGB_BLUE_GPIO_Port, RGB_BLUE_Pin, GPIO_PIN_RESET);
#else
    /* Raw KY-003 bench test, assuming the reference module's active-low output.
       Diagnostic colors only: this is not the security alarm state machine. */
    GPIO_PinState hall_signal = HAL_GPIO_ReadPin(HALL_SENSOR_GPIO_Port, HALL_SENSOR_Pin);
    uint8_t magnet_detected = (hall_signal == GPIO_PIN_RESET);

    HAL_GPIO_WritePin(STATUS_LED_GPIO_Port, STATUS_LED_Pin,
                     magnet_detected ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_GPIO_WritePin(RGB_RED_GPIO_Port, RGB_RED_Pin,
                     magnet_detected ? GPIO_PIN_RESET : GPIO_PIN_SET);
    HAL_GPIO_WritePin(RGB_GREEN_GPIO_Port, RGB_GREEN_Pin,
                     magnet_detected ? GPIO_PIN_SET : GPIO_PIN_RESET);
    HAL_GPIO_WritePin(RGB_BLUE_GPIO_Port, RGB_BLUE_Pin, GPIO_PIN_RESET);

    /* Report at startup and on raw input changes; no final filtering yet. */
    if (!hall_has_reported || hall_signal != hall_last_reported)
    {
      if (magnet_detected)
      {
        HAL_UART_Transmit(&huart2, hall_detected_message, sizeof(hall_detected_message) - 1, 100);
      }
      else
      {
        HAL_UART_Transmit(&huart2, hall_absent_message, sizeof(hall_absent_message) - 1, 100);
      }
      hall_last_reported = hall_signal;
      hall_has_reported = 1;
    }
#endif
    HAL_Delay(10);
#endif
  }
  /* USER CODE END 3 */
}

/**
  * @brief System Clock Configuration
  * @retval None
  */
void SystemClock_Config(void)
{
  RCC_OscInitTypeDef RCC_OscInitStruct = {0};
  RCC_ClkInitTypeDef RCC_ClkInitStruct = {0};

  /** Configure the main internal regulator output voltage
  */
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

  /** Initializes the RCC Oscillators according to the specified parameters
  * in the RCC_OscInitTypeDef structure.
  */
  RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_HSI;
  RCC_OscInitStruct.HSIState = RCC_HSI_ON;
  RCC_OscInitStruct.HSICalibrationValue = RCC_HSICALIBRATION_DEFAULT;
  RCC_OscInitStruct.PLL.PLLState = RCC_PLL_ON;
  RCC_OscInitStruct.PLL.PLLSource = RCC_PLLSOURCE_HSI;
  RCC_OscInitStruct.PLL.PLLM = 16;
  RCC_OscInitStruct.PLL.PLLN = 336;
  RCC_OscInitStruct.PLL.PLLP = RCC_PLLP_DIV4;
  RCC_OscInitStruct.PLL.PLLQ = 4;
  if (HAL_RCC_OscConfig(&RCC_OscInitStruct) != HAL_OK)
  {
    Error_Handler();
  }

  /** Initializes the CPU, AHB and APB buses clocks
  */
  RCC_ClkInitStruct.ClockType = RCC_CLOCKTYPE_HCLK|RCC_CLOCKTYPE_SYSCLK
                              |RCC_CLOCKTYPE_PCLK1|RCC_CLOCKTYPE_PCLK2;
  RCC_ClkInitStruct.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  RCC_ClkInitStruct.AHBCLKDivider = RCC_SYSCLK_DIV1;
  RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV2;
  RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV1;

  if (HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_2) != HAL_OK)
  {
    Error_Handler();
  }
}

/**
  * @brief USART2 Initialization Function
  * @param None
  * @retval None
  */
static void MX_USART2_UART_Init(void)
{

  /* USER CODE BEGIN USART2_Init 0 */

  /* USER CODE END USART2_Init 0 */

  /* USER CODE BEGIN USART2_Init 1 */

  /* USER CODE END USART2_Init 1 */
  huart2.Instance = USART2;
  huart2.Init.BaudRate = 115200;
  huart2.Init.WordLength = UART_WORDLENGTH_8B;
  huart2.Init.StopBits = UART_STOPBITS_1;
  huart2.Init.Parity = UART_PARITY_NONE;
  huart2.Init.Mode = UART_MODE_TX_RX;
  huart2.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart2.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart2) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN USART2_Init 2 */

  /* USER CODE END USART2_Init 2 */

}

/**
  * @brief GPIO Initialization Function
  * @param None
  * @retval None
  */
static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  /* USER CODE BEGIN MX_GPIO_Init_1 */

  /* USER CODE END MX_GPIO_Init_1 */

  /* GPIO Ports Clock Enable */
  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_GPIOH_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();

  /*Configure GPIO pin Output Level */
  HAL_GPIO_WritePin(GPIOA, STATUS_LED_Pin|BUZZER_CTRL_Pin, GPIO_PIN_RESET);

  /*Configure GPIO pin Output Level */
  HAL_GPIO_WritePin(GPIOB, RGB_RED_Pin|RGB_GREEN_Pin|RGB_BLUE_Pin, GPIO_PIN_RESET);

  /*Configure GPIO pin : B1_Pin */
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_IT_FALLING;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);

  /*Configure GPIO pins : STATUS_LED_Pin BUZZER_CTRL_Pin */
  GPIO_InitStruct.Pin = STATUS_LED_Pin|BUZZER_CTRL_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);

  /*Configure GPIO pin : HALL_SENSOR_Pin */
  GPIO_InitStruct.Pin = HALL_SENSOR_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(HALL_SENSOR_GPIO_Port, &GPIO_InitStruct);

  /*Configure GPIO pins : RGB_RED_Pin RGB_GREEN_Pin RGB_BLUE_Pin */
  GPIO_InitStruct.Pin = RGB_RED_Pin|RGB_GREEN_Pin|RGB_BLUE_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOB, &GPIO_InitStruct);

  /* USER CODE BEGIN MX_GPIO_Init_2 */

  /* USER CODE END MX_GPIO_Init_2 */
}

/* USER CODE BEGIN 4 */

/* USER CODE END 4 */

/**
  * @brief  This function is executed in case of error occurrence.
  * @retval None
  */
void Error_Handler(void)
{
  /* USER CODE BEGIN Error_Handler_Debug */
  /* User can add his own implementation to report the HAL error return state */
  __disable_irq();
  while (1)
  {
  }
  /* USER CODE END Error_Handler_Debug */
}
#ifdef USE_FULL_ASSERT
/**
  * @brief  Reports the name of the source file and the source line number
  *         where the assert_param error has occurred.
  * @param  file: pointer to the source file name
  * @param  line: assert_param error line source number
  * @retval None
  */
void assert_failed(uint8_t *file, uint32_t line)
{
  /* USER CODE BEGIN 6 */
  /* User can add his own implementation to report the file name and line number,
     ex: printf("Wrong parameters value: file %s on line %d\r\n", file, line) */
  /* USER CODE END 6 */
}
#endif /* USE_FULL_ASSERT */
