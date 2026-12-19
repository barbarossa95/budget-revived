import { expandViewport, init, isTMA, miniApp, retrieveRawInitData } from '@telegram-apps/sdk';

/**
 * Единственный модуль приложения, который обращается к среде Telegram через официальный
 * SDK `@telegram-apps/sdk`; импорт пакетов SDK в остальном коде запрещён линтером
 * (см. `eslint.config.js`). Вне Telegram обе функции ничего не делают.
 *
 * Любое исключение SDK гасится здесь: мост не обязателен для работы приложения, и его
 * ошибка не должна уводить приложение в границу ошибок.
 */

/** Мост уже запущен в этом запуске приложения (повторный запуск ничего не добавляет). */
let initialised = false;

/**
 * Запускает мост, если приложение открыто в Telegram, и выполняет минимальный жизненный
 * цикл: `init` → `ready` (скрыть плейсхолдер Telegram) → `expand` (раскрыть окно на всю
 * высоту). Вне Telegram ничего не делает. Идемпотентна.
 */
export function initTelegramBridge(): void {
  if (initialised) return;
  try {
    if (!isTMA()) return;
    initialised = true;
    // Канал стилей Telegram — это тема оболочки, вне объёма приложения: стили не принимаются.
    init({ acceptCustomStyles: false });
    miniApp.ready.ifAvailable();
    expandViewport.ifAvailable();
  } catch {
    // Мост не обязателен для работы: приложение продолжит как без Telegram.
  }
}

/**
 * Сырые данные входа (`initData`) в том виде, в каком их передал Telegram, либо `null` —
 * вне Telegram, без данных или при ошибке моста. Строка не разбирается и не меняется:
 * подпись проверяет API.
 */
export function getTelegramInitData(): string | null {
  try {
    return isTMA() ? (retrieveRawInitData() ?? null) : null;
  } catch {
    return null;
  }
}
