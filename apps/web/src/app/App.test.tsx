import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Empty, theme } from 'antd';
import { existsSync } from 'node:fs';
import { useLocation } from 'react-router';

import { englishAssistiveText } from '../test/a11y';
import { cssRule, pixels, readFile } from '../test/css';
import { renderApp } from '../test/render';
import { App } from './App';
import { theme as themeConfig } from './theme';

const read = (relativeUrl: string): string => readFile(new URL(relativeUrl, import.meta.url));

const navLink = (name: string) => screen.getByRole('link', { name });

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

// Сессия создаётся без сети: защита маршрутов открывает оболочку вошедшему пользователю.
const renderRoutes = (path: string) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries: [path], signedIn: true },
  );

const renderAccountsWithoutNetwork = () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  const view = renderRoutes('/accounts');
  return { ...view, fetchMock };
};

const shellCss = (): string => read('./styles.css');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Интерфейс на русском языке', () => {
  it('Открыта любая страница: язык документа — ru, навигация показывает «Главная» и «Счета»', () => {
    // Язык документа задаёт index.html; в тесте он читается как файл.
    const html = read('../../index.html');

    expect(html).toMatch(/<html\s+lang="ru"\s*>/);

    renderApp(<App />, { signedIn: true });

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

  it('Фавикон: index.html ссылается на /favicon.svg, файл — корректный SVG', () => {
    // Без явного фавикона браузер запрашивает /favicon.ico и получает 404 в консоли.
    const html = read('../../index.html');
    expect(html).toMatch(
      /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/favicon\.svg"\s*\/?>/,
    );

    const faviconRelative = '../../public/favicon.svg';
    const faviconUrl = new URL(faviconRelative, import.meta.url);
    expect(existsSync(faviconUrl)).toBe(true);

    const svg = readFile(faviconUrl);
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.documentElement.nodeName).toBe('svg');
  });

  it('Встроенный текст компонента: пустые данные — на русском, а не в исходной английской локали', () => {
    // Рендер через настоящую цепочку провайдеров: локаль задаёт `AppProviders`.
    renderApp(<Empty />);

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
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
  });

  it('Переход по навигации: нажатие «Счета» меняет адрес на /accounts, активным становится раздел «Счета»', async () => {
    const user = userEvent.setup();
    renderRoutes('/');

    await user.click(navLink('Счета'));

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/accounts');
    expect(navLink('Счета')).toHaveAttribute('aria-current', 'page');
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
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

describe('Структура заголовков', () => {
  it.each([
    ['/', 'Главная'],
    ['/accounts', 'Счета'],
    ['/unknown', 'Страница не найдена'],
  ])('Адрес %s: единственный h1 — заголовок страницы «%s», заголовков h2–h6 нет', (path, title) => {
    renderRoutes(path);

    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: title }));

    // Название приложения в шапке — не заголовок документа.
    expect(within(screen.getByRole('banner')).queryAllByRole('heading')).toHaveLength(0);
  });
});

describe('Раздел «Счета» показывает заглушку', () => {
  it('Открыт раздел «Счета»: заголовок «Счета», текст заглушки, запросов к API нет', () => {
    const { fetchMock } = renderAccountsWithoutNetwork();

    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(screen.getByText('Здесь будет список счетов.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Страница 404', () => {
  it('Открыт неизвестный адрес: «Страница не найдена» и «На главную», оболочка сохранена', () => {
    renderRoutes('/unknown');

    // Заголовок для скринридеров (h1) и подпись под «404».
    expect(screen.getAllByText('Страница не найдена')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'На главную' })).toBeInTheDocument();
    expect(navLink('Главная')).toBeInTheDocument();
    expect(navLink('Счета')).toBeInTheDocument();
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
  });

  it('Открыт несуществующий адрес: страница ошибки показана на русском языке — встроенная картинка antd «404» с заголовком «No Found» заменена', () => {
    const { container } = renderRoutes('/unknown');

    expect(container.querySelector('.ant-result-image')).toBeNull();
    expect(container.querySelector('svg title')).toBeNull();
    expect(screen.queryByRole('img', { name: /no found|file-search/i })).not.toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
    // Видимый текст страницы ошибки — русский: латиницы (в том числе «Not Found») нет.
    expect(screen.getAllByText('Страница не найдена')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'На главную' })).toBeInTheDocument();
    expect(screen.getByRole('main').textContent ?? '').not.toMatch(/[A-Za-z]/);
  });

  it('Возврат на главную: адрес / и показана главная страница', async () => {
    const user = userEvent.setup();
    renderRoutes('/unknown');

    await user.click(screen.getByRole('button', { name: 'На главную' }));

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(screen.queryByText('Страница не найдена')).not.toBeInTheDocument();
  });
});

describe('Навигация рассчитана на касание и безопасные зоны', () => {
  it('Размер пунктов навигации: каждый пункт имеет класс app-nav__item, который задаёт не менее 44×44 px', () => {
    renderApp(<App />, { signedIn: true });

    const items = screen.getAllByRole('link').filter((link) => link.closest('nav') !== null);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item).toHaveClass('app-nav__item');
    }

    // Сам размер подтверждается чтением CSS.
    const itemRule = cssRule(shellCss(), '.app-nav__item');
    expect(itemRule).not.toBe('');
    expect(pixels(itemRule, 'min-width')).toBeGreaterThanOrEqual(44);
    expect(pixels(itemRule, 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('Безопасная зона в стилях: правило нижней навигации содержит env(safe-area-inset-bottom) и боковые вырезы', () => {
    const navRule = cssRule(shellCss(), '.app-nav');

    expect(navRule).toContain('env(safe-area-inset-bottom)');
    expect(navRule).toMatch(/position:\s*fixed/);
    // Вырезы слева и справа (альбомная ориентация) тоже не накрывают пункты.
    expect(navRule).toContain('env(safe-area-inset-left)');
    expect(navRule).toContain('env(safe-area-inset-right)');

    // Отступ контента под навигацию — тоже с учётом безопасной зоны.
    const shellRule = cssRule(shellCss(), '.app');
    expect(shellRule).toContain('env(safe-area-inset-bottom)');
  });

  it('Высота навигации: рамка и отступы входят в зарезервированную высоту (border-box)', () => {
    const css = shellCss();
    const navRule = cssRule(css, '.app-nav');

    // С content-box реальная высота была бы 56 + отступы + рамка — больше зарезервированных 56 px.
    expect(navRule).toMatch(/box-sizing:\s*border-box/);
    expect(navRule).toMatch(/min-height:\s*var\(--app-nav-height\)/);

    // Зарезервированное место — та же переменная плюс безопасная зона снизу.
    const shellRule = cssRule(css, '.app');
    expect(shellRule).toMatch(
      /padding-bottom:\s*calc\(var\(--app-nav-height\) \+ env\(safe-area-inset-bottom\)\)/,
    );
  });

  it('Цвет активного пункта берётся из темы antd, а не задан в CSS вручную', () => {
    const { container } = renderApp(<App />, { signedIn: true });

    // В стилях — переменная, а не цвет из токена antd, продублированный руками.
    const activeRule = cssRule(shellCss(), '.app-nav__item--active');
    expect(activeRule).toContain('color: var(--app-nav-active-color)');
    expect(shellCss()).not.toMatch(/#1677ff/i);

    // Значение переменной на корне оболочки — colorPrimary темы.
    const colorPrimary = theme.getDesignToken(themeConfig).colorPrimary;
    expect(container.querySelector('.app')).toHaveStyle({
      '--app-nav-active-color': colorPrimary,
    });
  });

  it('Узкий экран: вошедшим при 360 px горизонтальной прокрутки нет — в стилях нет фиксированных ширин больше экрана (ширины в px не превышают 320)', () => {
    renderRoutes('/');

    // Оба пункта навигации на экране; сами размеры и отсутствие прокрутки подтверждаются чтением CSS.
    expect(navLink('Главная')).toBeInTheDocument();
    expect(navLink('Счета')).toBeInTheDocument();

    const css = shellCss();
    // "нет фиксированных ширин больше экрана" — свойство подтверждается только чтением CSS
    const fixedWidths = [...css.matchAll(/(?:^|[^-])width:\s*(\d+(?:\.\d+)?)px/g)].map((m) =>
      Number(m[1]),
    );

    expect(fixedWidths.length).toBeGreaterThan(0);
    expect(fixedWidths.every((width) => width <= 320)).toBe(true);
    // Ширин относительно окна больше 100% тоже нет.
    expect(css).not.toMatch(/width:\s*(?:1\d\d|\d{3,})(?:\.\d+)?vw/);
  });
});

describe('Пользователь и выход в оболочке', () => {
  const banner = () => screen.getByRole('banner');

  it('Имя в шапке: «Budgen Revived» и «Иван Петров»; заголовков в шапке нет', () => {
    renderRoutes('/');

    expect(banner()).toHaveTextContent('Budgen Revived');
    const name = within(banner()).getByText('Иван Петров');
    // Полное имя — в атрибуте title: длинное имя обрезается многоточием.
    expect(name).toHaveClass('app-user');
    expect(name).toHaveAttribute('title', 'Иван Петров');
    expect(within(banner()).queryAllByRole('heading')).toHaveLength(0);
  });

  it('«Выйти» — кнопка с таким доступным именем; текст для вспомогательных технологий — русский', () => {
    const { container } = renderRoutes('/');

    expect(within(banner()).getByRole('button', { name: 'Выйти' })).toBeInTheDocument();
    expect(within(banner()).getByRole('button', { name: 'Выйти' })).toHaveTextContent('Выйти');
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('Стили шапки: строка (display: flex), имя пользователя обрезается многоточием и не шире экрана', () => {
    const css = shellCss();

    expect(cssRule(css, '.app-header')).toMatch(/display:\s*flex/);
    const userRule = cssRule(css, '.app-user');
    expect(userRule).toMatch(/min-width:\s*0/);
    expect(userRule).toMatch(/text-overflow:\s*ellipsis/);
    // Новых фиксированных ширин больше экрана нет (та же проверка, что и для узкого экрана).
    const fixedWidths = [...css.matchAll(/(?:^|[^-])width:\s*(\d+(?:\.\d+)?)px/g)].map((match) =>
      Number(match[1]),
    );
    expect(fixedWidths.every((width) => width <= 320)).toBe(true);
  });
});
