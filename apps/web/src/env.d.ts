/// <reference types="vite/client" />

// Переменные сборки веб-клиента (префикс `VITE_`): дополняют типы `vite/client`, иначе
// обращение к неизвестному ключу имело бы тип `any`. Значения — строки или `undefined`.
interface ImportMetaEnv {
  readonly VITE_DEV_AUTH_ENABLED?: string;
  readonly VITE_TELEGRAM_BOT_USERNAME?: string;
}
