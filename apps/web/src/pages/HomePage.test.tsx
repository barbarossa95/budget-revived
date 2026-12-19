import { focusManager, useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HealthDegradedResponse, HealthResponse } from '../shared/api/generated/model';
import { SERVER_UNREACHABLE_MESSAGE } from '../shared/api/errors';
import { englishAssistiveText } from '../test/a11y';
import { cssRule, mediaBlock, readFile } from '../test/css';
import { renderApp } from '../test/render';
import { HomePage, UNEXPECTED_RESPONSE_MESSAGE } from './HomePage';

const healthy: HealthResponse = { status: 'ok', database: 'ok' };
const degraded: HealthDegradedResponse = { status: 'degraded', database: 'unavailable' };

const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Так отвечает сервер разработки, когда API за прокси не запущен: пустое тело, text/plain.
const emptyResponse = (status: number) =>
  new Response(null, { status, headers: { 'content-type': 'text/plain' } });

const htmlResponse = () =>
  new Response('<!doctype html><html><body><h1>502 Bad Gateway</h1></body></html>', {
    status: 502,
    headers: { 'content-type': 'text/html' },
  });

// Каждый вызов fetch отвечает (или отклоняется) следующим элементом списка по порядку.
const stubFetch = (...outcomes: Array<Response | Error>) => {
  const fetchMock = vi.fn<typeof fetch>();
  for (const outcome of outcomes) {
    if (outcome instanceof Error) fetchMock.mockRejectedValueOnce(outcome);
    else fetchMock.mockResolvedValueOnce(outcome);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const technicalStrings =
  /failed to fetch|internal server error|bad gateway|<html|<\/|http|typeerror/i;

const retryButton = () => screen.getByRole('button', { name: 'Повторить' });

const read = (relativeUrl: string): string => readFile(new URL(relativeUrl, import.meta.url));

/** Обычный запрос без особых опций: с ним проверяется, что возврат в окно вообще вызывает обновление. */
function FocusProbe({ queryFn }: { queryFn: () => Promise<string> }) {
  useQuery({ queryKey: ['focus-probe'], queryFn });
  return null;
}

afterEach(() => {
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});

describe('Главная страница показывает состояние API', () => {
  it('Ответ ещё не получен: индикатор загрузки и текст «Проверяем связь с сервером…»', async () => {
    const fetchMock = stubFetch();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));

    renderApp(<HomePage />);

    expect(screen.getByText('Проверяем связь с сервером…')).toBeInTheDocument();
    expect(document.querySelector('.ant-spin[aria-busy="true"]')).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
  });

  it('API и база данных доступны: «API доступен», текста об ошибке нет', async () => {
    const fetchMock = stubFetch(jsonResponse(healthy, 200));

    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText('API доступен')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(screen.queryByText('Проверяем связь с сервером…')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
  });

  it('База данных недоступна: предупреждение «API отвечает, но база данных недоступна» и кнопка «Повторить»', async () => {
    stubFetch(jsonResponse(degraded, 503));

    renderApp(<HomePage />);

    expect(await screen.findByText('API отвечает, но база данных недоступна')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText('API доступен')).not.toBeInTheDocument();
  });

  it('Пустой ответ 503 без тела degraded — общее сообщение, а не предупреждение о базе', async () => {
    stubFetch(emptyResponse(503));

    renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('API отвечает, но база данных недоступна')).not.toBeInTheDocument();
  });
});

describe('Ответ 200 не по контракту', () => {
  it('Пустое тело: запасное сообщение и «Повторить», приложение не падает', async () => {
    const fetchMock = stubFetch(emptyResponse(200), jsonResponse(healthy, 200));

    renderApp(<HomePage />);

    expect(await screen.findByText(UNEXPECTED_RESPONSE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('API доступен')).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();

    await userEvent.setup().click(retryButton());

    expect(await screen.findByText('API доступен')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('Тело null: то же запасное сообщение — «доступен» не показывается', async () => {
    stubFetch(jsonResponse(null, 200));

    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(UNEXPECTED_RESPONSE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
  });

  it('Запасное сообщение — русская строка без технических терминов', () => {
    expect(UNEXPECTED_RESPONSE_MESSAGE).toMatch(/^[А-Яа-яЁё ,.…]+$/);
  });
});

describe('Общее правило ошибок', () => {
  it('API не запущен: 500 с пустым телом — общее сообщение, технических строк нет, «Повторить» отправляет запрос заново', async () => {
    const fetchMock = stubFetch(emptyResponse(500), jsonResponse(healthy, 200));

    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(screen.queryByText('API доступен')).not.toBeInTheDocument();

    await userEvent.setup().click(retryButton());

    expect(await screen.findByText('API доступен')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/health', '/api/health']);
  });

  it('Сервер разработки при остановленном API: 502 с пустым телом — то же общее сообщение', async () => {
    // Фактический вид остановленного API в разработке у Vite 8: 502, пустое тело, text/plain.
    const fetchMock = stubFetch(emptyResponse(502));
    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(retryButton()).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Сетевая ошибка в браузере: то же общее сообщение, строки «Failed to fetch» нет', async () => {
    const fetchMock = stubFetch(new TypeError('Failed to fetch'));
    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
    expect(retryButton()).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Внутренняя ошибка сервера: 500 с JSON — общее сообщение, строка «Internal Server Error» на странице отсутствует', async () => {
    const fetchMock = stubFetch(jsonResponse({ detail: 'Internal Server Error' }, 500));
    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Плохой шлюз: 502 с HTML — общее сообщение без фрагментов HTML', async () => {
    const fetchMock = stubFetch(htmlResponse());
    const { container } = renderApp(<HomePage />);

    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(technicalStrings);
    // Единственный заголовок — заголовок страницы; «502 Bad Gateway» из тела ответа не попал в разметку.
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Главная');
    expect(container.textContent).not.toContain('502 Bad Gateway');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Нажатие «Повторить» отправляет второй запрос на /api/health', async () => {
    const fetchMock = stubFetch(htmlResponse(), jsonResponse(healthy, 200));

    renderApp(<HomePage />);
    await screen.findByText(SERVER_UNREACHABLE_MESSAGE);

    await userEvent.setup().click(retryButton());

    expect(await screen.findByText('API доступен')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/health', '/api/health']);
  });

  it('Значки уведомлений не читаются по-английски: состояние уже названо русским текстом', async () => {
    stubFetch(htmlResponse());
    const { container } = renderApp(<HomePage />);
    await screen.findByText(SERVER_UNREACHABLE_MESSAGE);

    expect(englishAssistiveText(container)).toEqual([]);
    expect(
      screen.queryByRole('img', { name: /close-circle|exclamation-circle/i }),
    ).not.toBeInTheDocument();
  });
});

describe('Уведомление с действием на узком экране', () => {
  it('Блок действия имеет класс app-alert__actions, а стили переносят его под текст при ширине до 575 px', async () => {
    stubFetch(emptyResponse(500));
    renderApp(<HomePage />);
    await screen.findByText(SERVER_UNREACHABLE_MESSAGE);

    const actions = retryButton().closest('.app-alert__actions');
    expect(actions).not.toBeNull();
    expect(retryButton().closest('[role="alert"]')).toHaveClass('app-alert');

    const css = read('../app/styles.css');
    expect(cssRule(css, '.app-alert')).toMatch(/flex-wrap:\s*wrap/);

    const narrow = mediaBlock(css, '(max-width: 575px)');
    expect(narrow).not.toBe('');
    expect(cssRule(narrow, '.app-alert .app-alert__actions')).toMatch(/flex-basis:\s*100%/);
  });

  it('Без действия (успех) блока действия нет', async () => {
    stubFetch(jsonResponse(healthy, 200));
    const { container } = renderApp(<HomePage />);
    await screen.findByText('API доступен');

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('.app-alert__actions')).toBeNull();
  });
});

describe('Возврат в окно приложения', () => {
  it('Состояние API не перезапрашивается само: обновляет только кнопка «Повторить»', async () => {
    const fetchMock = stubFetch(jsonResponse(healthy, 200));
    const probeQuery = vi.fn().mockResolvedValue('ok');

    renderApp(
      <>
        <HomePage />
        <FocusProbe queryFn={probeQuery} />
      </>,
    );
    await screen.findByText('API доступен');
    await waitFor(() => expect(probeQuery).toHaveBeenCalledTimes(1));

    // Пользователь ушёл из приложения и вернулся.
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    // Обычный запрос обновляется при возврате — значит, механизм в тесте работает…
    await waitFor(() => expect(probeQuery).toHaveBeenCalledTimes(2));
    // …а состояние API — нет.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
