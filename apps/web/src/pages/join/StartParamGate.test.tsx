import { act, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { useLocation } from 'react-router';

import { App } from '../../app/App';
import { getTelegramStartParam } from '../../shared/telegram/telegramBridge';
import { FAMILY, accountsResponse } from '../../test/accounts';
import { requestsTo } from '../../test/auth';
import { renderApp } from '../../test/render';
import { joinedResponse } from '../../test/sharing';
import { HANDLED_START_PARAM_KEY } from './startParamMemory';

const JOIN = '/api/invites/join';
const SIGNING_IN = 'Выполняется вход…';

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const currentPath = () => screen.getByRole('status', { name: 'Текущий адрес' });

/** Настоящее приложение (в `StrictMode`) на заданном адресе с сессией. */
const renderGate = (path: string) =>
  renderApp(
    <StrictMode>
      <App />
      <LocationProbe />
    </StrictMode>,
    { initialEntries: [path], signedIn: true },
  );

/** Заглушка сети: запрос присоединения висит до отпускания, список счетов отвечает всегда. */
const stubJoin = () => {
  let release!: (response: Response) => void;
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(accountsResponse([FAMILY])));
  fetchMock.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, release: (response: Response) => release(response) };
};

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(getTelegramStartParam).mockReturnValue(null);
});

describe('Присоединение по параметру запуска Telegram', () => {
  it('Переход по параметру запуска один раз: /join/<token> и один запрос; экран входа не появляется; повторный запуск с тем же параметром не переходит, с другим — переходит', async () => {
    vi.mocked(getTelegramStartParam).mockReturnValue('t');
    // Каждый текст документа, который когда-либо показывался, — экран входа не должен появиться ни на одном шаге.
    const shown: string[] = [];
    const observer = new MutationObserver(() => {
      shown.push(document.body.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      const { fetchMock, release } = stubJoin();
      const first = renderGate('/');

      // Ни синхронно после рендера, ни при последующих шагах — экран «Выполняется вход…» не показывается.
      expect(document.body.textContent).not.toContain(SIGNING_IN);
      expect(currentPath()).toHaveTextContent('/join/t');
      expect(
        screen.getByRole('heading', { level: 1, name: 'Присоединение к счёту' }),
      ).toBeVisible();
      expect(screen.getByRole('navigation')).toBeInTheDocument();
      expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);
      expect(fetchMock.mock.calls[0]?.[1]?.body).toBe('{"token":"t"}');
      expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBe('t');

      await act(async () => {
        release(joinedResponse(FAMILY));
      });

      expect(await screen.findByText('Вы присоединились к счёту «Семейный»')).toBeInTheDocument();
      expect(currentPath()).toHaveTextContent('/accounts');
      expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);
      first.unmount();

      // Перезагрузка на /accounts с тем же параметром: перехода и запроса нет, раздел «Счета» показан.
      const reloaded = stubJoin();
      const second = renderGate('/accounts');
      expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeVisible();
      expect(currentPath()).toHaveTextContent('/accounts');
      expect(requestsTo(reloaded.fetchMock, JOIN)).toHaveLength(0);
      expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBe('t');
      second.unmount();
    } finally {
      observer.disconnect();
    }
    expect(shown.join('\n')).not.toContain(SIGNING_IN);

    // Другой параметр в той же сессии обрабатывается так же.
    vi.mocked(getTelegramStartParam).mockReturnValue('t2');
    const next = stubJoin();
    renderGate('/');
    expect(currentPath()).toHaveTextContent('/join/t2');
    expect(requestsTo(next.fetchMock, JOIN)).toHaveLength(1);
    expect(next.fetchMock.mock.calls[0]?.[1]?.body).toBe('{"token":"t2"}');
    expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBe('t2');
  });

  it('Без параметра запуска: адреса прежние, запросов присоединения нет', async () => {
    vi.mocked(getTelegramStartParam).mockReturnValue(null);
    const { fetchMock } = stubJoin();

    const home = renderGate('/');
    expect(currentPath()).toHaveTextContent('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeVisible();
    expect(document.body.textContent).not.toContain(SIGNING_IN);
    home.unmount();

    renderGate('/accounts');
    expect(currentPath()).toHaveTextContent('/accounts');
    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeVisible();
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(0);
    expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBeNull();
  });
});
