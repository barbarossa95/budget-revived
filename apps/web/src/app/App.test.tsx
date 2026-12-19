import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider, Empty } from 'antd';
import ruRU from 'antd/locale/ru_RU';
import { readFileSync } from 'node:fs';
import { useLocation } from 'react-router';

import { renderApp } from '../test/render';
import { App } from './App';
import { theme } from './theme';

const read = (relativeUrl: string): string =>
  readFileSync(new URL(relativeUrl, import.meta.url), 'utf8');

const navLink = (name: string) => screen.getByRole('link', { name });

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const renderRoutes = (path: string) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries: [path] },
  );

const renderAccountsWithoutNetwork = () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  const view = renderRoutes('/accounts');
  return { ...view, fetchMock };
};

// Правило CSS по селектору (без вложенности и комментариев внутри блока).
const cssRule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? '';
};

const pixels = (rule: string, property: string): number => {
  const match = rule.match(new RegExp(`${property}:\\s*(\\d+(?:\\.\\d+)?)px`));
  return match?.[1] ? Number(match[1]) : 0;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Интерфейс на русском языке', () => {
  it('Открыта любая страница: язык документа — ru, навигация показывает «Главная» и «Счета»', () => {
    // Язык документа задаёт index.html; в тесте он читается как файл.
    const html = read('../../index.html');

    expect(html).toMatch(/<html\s+lang="ru"\s*>/);

    renderApp(<App />);

    expect(navLink('Главная')).toBeInTheDocument();
    expect(navLink('Счета')).toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveTextContent('Budgen Revived');
  });

  it('Мета-тег viewport: width=device-width, initial-scale=1, viewport-fit=cover', () => {
    const html = read('../../index.html');

    expect(html).toMatch(
      /<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1, viewport-fit=cover"\s*\/?>/,
    );
  });

  it('Заголовок документа и корневой элемент', () => {
    const html = read('../../index.html');

    expect(html).toContain('<title>Budgen Revived</title>');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('lang="ru"');
    expect(html).toContain('viewport-fit=cover');
  });

  it('Встроенный текст компонента: пустые данные — на русском, а не в исходной английской локали', () => {
    render(
      <ConfigProvider locale={ruRU} theme={theme}>
        <Empty />
      </ConfigProvider>,
    );

    // Текст встроен и в описание, и в заголовок иллюстрации (svg > title): проверяем описание.
    expect(screen.getByText('Нет данных', { ignore: 'script, style, title' })).toBeInTheDocument();
    expect(screen.queryByText('No data')).not.toBeInTheDocument();
  });
});

describe('Разделы и маршруты', () => {
  it('Открыт корень: активен раздел «Главная» и показана главная страница', () => {
    renderRoutes('/');

    expect(navLink('Главная')).toHaveAttribute('aria-current', 'page');
    expect(navLink('Счета')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 4, name: 'Главная' })).toBeInTheDocument();
  });

  it('Переход по навигации: нажатие «Счета» меняет адрес на /accounts, активным становится раздел «Счета»', async () => {
    const user = userEvent.setup();
    renderRoutes('/');

    await user.click(navLink('Счета'));

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/accounts');
    expect(navLink('Счета')).toHaveAttribute('aria-current', 'page');
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 4, name: 'Счета' })).toBeInTheDocument();
  });

  it('Прямое открытие адреса раздела: /accounts открывает раздел без ошибки', () => {
    renderRoutes('/accounts');

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/accounts');
    expect(navLink('Счета')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Здесь будет список счетов.')).toBeInTheDocument();
  });

  it('Раздел «Счета» остаётся активным на вложенном адресе /accounts/abc', () => {
    renderRoutes('/accounts/abc');

    expect(navLink('Счета')).toHaveAttribute('aria-current', 'page');
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
  });
});

describe('Раздел «Счета» показывает заглушку', () => {
  it('Открыт раздел «Счета»: заголовок «Счета», текст заглушки, запросов к API нет', () => {
    const { fetchMock } = renderAccountsWithoutNetwork();

    expect(screen.getByRole('heading', { level: 4, name: 'Счета' })).toBeInTheDocument();
    expect(screen.getByText('Здесь будет список счетов.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Страница 404', () => {
  it('Открыт неизвестный адрес: «Страница не найдена» и «На главную», оболочка сохранена', () => {
    renderRoutes('/unknown');

    expect(screen.getAllByText('Страница не найдена').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'На главную' })).toBeInTheDocument();
    expect(navLink('Главная')).toBeInTheDocument();
    expect(navLink('Счета')).toBeInTheDocument();
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
  });

  it('Возврат на главную: адрес / и показана главная страница', async () => {
    const user = userEvent.setup();
    renderRoutes('/unknown');

    await user.click(screen.getByRole('button', { name: 'На главную' }));

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/');
    expect(screen.getByRole('heading', { level: 4, name: 'Главная' })).toBeInTheDocument();
    expect(screen.queryByText('Страница не найдена')).not.toBeInTheDocument();
  });
});

describe('Навигация рассчитана на касание и безопасные зоны', () => {
  it('Размер пунктов навигации: каждый пункт имеет класс app-nav__item, который задаёт не менее 44×44 px', () => {
    renderApp(<App />);

    const items = screen.getAllByRole('link').filter((link) => link.closest('nav') !== null);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item).toHaveClass('app-nav__item');
    }

    // Сам размер подтверждается чтением CSS.
    const itemRule = cssRule(read('./styles.css'), '.app-nav__item');
    expect(itemRule).not.toBe('');
    expect(pixels(itemRule, 'min-width')).toBeGreaterThanOrEqual(44);
    expect(pixels(itemRule, 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('Безопасная зона в стилях: правило нижней навигации содержит env(safe-area-inset-bottom)', () => {
    const navRule = cssRule(read('./styles.css'), '.app-nav');

    expect(navRule).toContain('env(safe-area-inset-bottom)');
    expect(navRule).toMatch(/position:\s*fixed/);

    // Отступ контента под навигацию — тоже с учётом безопасной зоны.
    const shellRule = cssRule(read('./styles.css'), '.app');
    expect(shellRule).toContain('env(safe-area-inset-bottom)');
  });

  it('Нет фиксированных ширин больше экрана и не превышающих 100%', () => {
    const css = read('./styles.css');
    // "нет фиксированных ширин больше экрана" — свойство подтверждается только чтением CSS
    const fixedWidths = [...css.matchAll(/(?:^|[^-])width:\s*(\d+(?:\.\d+)?)px/g)].map((m) =>
      Number(m[1]),
    );

    expect(fixedWidths.every((width) => width <= 320)).toBe(true);
  });
});
