import { theme } from 'antd';

import { theme as themeConfig } from './theme';

const channel = (hex: string, offset: number): number =>
  Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;

/** Относительная яркость цвета по WCAG 2.x (sRGB). */
const luminance = (hex: string): number => {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const value = channel(hex, offset);
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

/** Контраст по WCAG 2.x: от 1:1 до 21:1. */
const contrast = (first: string, second: string): number => {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
};

describe('Контраст основного цвета темы', () => {
  it('Формула: чёрное на белом — 21:1, белый на белом — 1:1', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });

  it('Цвет active пункта навигации (12 px на белом): контраст с белым не ниже 4.5:1 (WCAG AA)', () => {
    const token = theme.getDesignToken(themeConfig);

    expect(token.colorPrimary).toBe(themeConfig.token?.colorPrimary);
    expect(contrast(token.colorPrimary, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('Умолчание antd #1677ff проверку не проходит — поэтому цвет задан в теме', () => {
    expect(contrast('#1677ff', '#ffffff')).toBeLessThan(4.5);
  });
});
