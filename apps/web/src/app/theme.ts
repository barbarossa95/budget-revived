import type { ThemeConfig } from 'antd';

/**
 * Мобильные токены оформления (задают только базу, проработанная тема — вне этого изменения):
 * - `colorPrimary: #0958d9` — тот же синий antd на тон темнее умолчания `#1677ff`: 6.2:1
 *   с белым вместо 4.1:1, поэтому мелкий текст этого цвета (подпись активного пункта
 *   навигации, 12 px) проходит WCAG AA (нужно ≥ 4.5:1);
 * - `controlHeight: 44` — цели нажатия не меньше 44 px;
 * - `fontSize: 16` — iOS не масштабирует поле при фокусе;
 * - `borderRadius: 10` — мягкие скругления для сенсорного интерфейса.
 */
export const theme: ThemeConfig = {
  token: {
    colorPrimary: '#0958d9',
    controlHeight: 44,
    fontSize: 16,
    borderRadius: 10,
  },
};
