import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Типы API не пишутся руками, поэтому единственный способ обратиться к сети —
// сгенерированный клиент через точку отправки запросов `src/shared/api/mutator.ts`.
// Запрещены обе формы обращения к `fetch`: по имени (`fetch(...)`, `const f = fetch`)
// и через любой объект (`self.fetch(...)`, `globalThis.fetch(...)`, `window.fetch(...)`,
// `window['fetch'](...)`).
const FETCH_ONLY_IN_MUTATOR =
  'Запросы к API отправляются только через src/shared/api/mutator.ts (сгенерированный клиент).';

// Приложение — обычное веб-приложение: вход идёт по ссылке бота через API, а не через среду
// Telegram, поэтому клиент не использует SDK Telegram. Пакеты SDK удалены из зависимостей,
// а правило не даёт вернуть их случайно — оно действует на любой файл `src`. Ограничены
// и импорты типов: для них пакет тоже пришлось бы установить.
const NO_TELEGRAM_SDK = 'Клиент не использует SDK Telegram: вход — по ссылке бота через API.';

export default tseslint.config(
  // Сгенерированный клиент пересобирается из контракта, `dist` — артефакт сборки.
  { ignores: ['dist', 'src/shared/api/generated', 'eslint.config.js'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: FETCH_ONLY_IN_MUTATOR }],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='fetch']",
          message: FETCH_ONLY_IN_MUTATOR,
        },
        {
          selector: "MemberExpression[property.type='Literal'][property.value='fetch']",
          message: FETCH_ONLY_IN_MUTATOR,
        },
      ],
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: '^@telegram-apps/', message: NO_TELEGRAM_SDK }] },
      ],
    },
  },
  {
    files: ['src/shared/api/mutator.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-syntax': 'off',
    },
  },
);
