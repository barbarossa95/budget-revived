import { inviteLinkFor, webInviteLink } from './inviteLinks';

const ORIGIN = 'http://localhost:5173';
const LINK = `${ORIGIN}/join/t`;

/*
 * Сценарии требования «Ссылка приглашения»: показывается ровно одна ссылка — веб-адрес
 * источника `<origin>/join/<токен>`; прежняя настройка имени бота на неё не влияет.
 */
describe('ссылка приглашения — всегда веб-адрес <origin>/join/<токен>', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('Имя бота задано: прежняя настройка VITE_TELEGRAM_BOT_USERNAME не влияет — единственная ссылка http://localhost:5173/join/t, Telegram-ссылки нет', async () => {
    // Настройка задана до загрузки модуля — как при сборке; модуль её не читает.
    vi.stubEnv('VITE_TELEGRAM_BOT_USERNAME', 'budgen_test_bot');
    vi.resetModules();

    const { inviteLinkFor: linkFor } = await import('./inviteLinks');

    expect(linkFor('t', { origin: ORIGIN })).toBe(LINK);
  });

  it('Имя бота не задано: показана ссылка http://localhost:5173/join/t, Telegram-ссылки нет', () => {
    expect(inviteLinkFor('t', { origin: ORIGIN })).toBe(LINK);
  });

  it('токен кодируется в пути', () => {
    // Произвольное значение ответа не подставляется в адрес «как есть».
    expect(webInviteLink(ORIGIN, 'a/b c')).toBe(`${ORIGIN}/join/a%2Fb%20c`);
  });
});
