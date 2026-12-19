import type { ThemeConfig } from 'antd';

/**
 * Мобильные токены оформления (задают только базу, проработанная тема — вне этого изменения):
 * - `controlHeight: 44` — цели нажатия не меньше 44 px;
 * - `fontSize: 16` — iOS не масштабирует поле при фокусе;
 * - `borderRadius: 10` — мягкие скругления для сенсорного интерфейса.
 */
export const theme: ThemeConfig = {
  token: {
    controlHeight: 44,
    fontSize: 16,
    borderRadius: 10,
  },
};
