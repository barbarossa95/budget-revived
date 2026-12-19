import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Типы API не пишутся руками, поэтому единственный способ обратиться к сети —
// сгенерированный клиент через точку отправки запросов `src/shared/api/mutator.ts`.
const FETCH_ONLY_IN_MUTATOR =
  'Запросы к API отправляются только через src/shared/api/mutator.ts (сгенерированный клиент).';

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
      'no-restricted-properties': [
        'error',
        { object: 'globalThis', property: 'fetch', message: FETCH_ONLY_IN_MUTATOR },
        { object: 'window', property: 'fetch', message: FETCH_ONLY_IN_MUTATOR },
      ],
    },
  },
  {
    files: ['src/shared/api/mutator.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-properties': 'off',
    },
  },
);
