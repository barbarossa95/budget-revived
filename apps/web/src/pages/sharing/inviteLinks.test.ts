import { inviteLinkFor, telegramInviteLink, webInviteLink } from './inviteLinks';

it('с именем бота — Telegram-ссылка, без него — веб-ссылка источника; токен кодируется', () => {
  expect(
    inviteLinkFor('t', { botUsername: 'budgen_test_bot', origin: 'http://localhost:5173' }),
  ).toBe('https://t.me/budgen_test_bot/app?startapp=t');
  expect(inviteLinkFor('t', { botUsername: null, origin: 'http://localhost:5173' })).toBe(
    'http://localhost:5173/join/t',
  );
  // Произвольное значение параметра не подставляется в адрес «как есть».
  expect(webInviteLink('http://localhost:5173', 'a/b c')).toBe(
    'http://localhost:5173/join/a%2Fb%20c',
  );
  expect(telegramInviteLink('budgen_test_bot', 'a/b')).toBe(
    'https://t.me/budgen_test_bot/app?startapp=a%2Fb',
  );
});
