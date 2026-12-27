import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import {
  ALL_ACCOUNTS,
  CASH,
  OWNER_ACCOUNTS,
  accountsResponse,
  enableFocusTrap,
  renderAccountApp,
} from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, pixels, readFile } from '../../test/css';
import { type Outcome, emptyResponse, jsonResponse, requestsTo, stubFetch } from '../../test/auth';
import {
  INVITE,
  MEMBERS,
  PYOTR,
  inviteCreatedResponse,
  invitesResponse,
  membersResponse,
} from '../../test/sharing';
import { formatInviteMoment } from './inviteDates';

const LIST = '/api/accounts';
const CASH_URL = `${LIST}/${CASH.id}`;
const MEMBERS_URL = `${CASH_URL}/members`;
const INVITES_URL = `${CASH_URL}/invites`;

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

const dialog = () => screen.getByRole('dialog');
const withinDialog = () => within(dialog());

/** Открывает окно участников действием в строке счёта и ждёт списки. */
const openMembers = async (user: ReturnType<typeof userEvent.setup>, name = 'Наличные') => {
  await user.click(screen.getByRole('button', { name: `Участники счёта «${name}»` }));
  await screen.findByRole('dialog');
  return withinDialog();
};

/** Ставит `navigator.clipboard` и возвращает снятие заглушки (в jsdom его нет). */
const stubClipboard = (writeText: () => Promise<void>): (() => void) => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return () => {
    Reflect.deleteProperty(navigator, 'clipboard');
  };
};

/** Строка списка внутри окна по тексту `.sharing-row__name`. */
const sharingRow = (name: string): HTMLElement => {
  const element = withinDialog()
    .getAllByText(name, { selector: '.sharing-row__name' })
    .map((node) => node.closest<HTMLElement>('li'))[0];
  if (element === undefined || element === null) throw new Error(`В окне нет строки «${name}»`);
  return element;
};

const rowNames = (): (string | undefined)[] =>
  withinDialog()
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.sharing-row__name')?.textContent);

const calls = (fetchMock: ReturnType<typeof stubFetch>, from: number): string[] =>
  fetchMock.mock.calls.slice(from).map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`);

/** Ответы для окна владельца «Наличные»: раздел, участники, приглашения — и далее `extra`. */
const ownerResponses = (invites: Outcome, ...extra: Outcome[]) =>
  stubFetch(accountsResponse(OWNER_ACCOUNTS), membersResponse(MEMBERS), invites, ...extra);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Окно «Участники счёта»', () => {
  it('Окно участников: владельцу — список с метками, «Пригласить по ссылке» и раздел «Приглашения»; участнику — только список без запроса приглашений', async () => {
    const fetchMock = stubFetch(
      accountsResponse(ALL_ACCOUNTS),
      membersResponse(MEMBERS),
      invitesResponse([]),
      membersResponse(MEMBERS),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();

    // Владелец «Наличных».
    const owner = await openMembers(user);
    expect(dialog()).toHaveAccessibleName('Участники счёта «Наличные»');
    await waitFor(() => expect(rowNames()).toEqual(['Иван Петров', 'Пётр', 'Анна']));
    expect(sharingRow('Иван Петров')).toHaveTextContent('Владелец');
    expect(sharingRow('Пётр')).toHaveTextContent('Участник');
    expect(sharingRow('Анна')).toHaveTextContent('Участник');
    // У строки владельца действия удаления нет, у строк участников — есть.
    expect(
      within(sharingRow('Иван Петров')).queryByRole('button', { name: /^Удалить участника/ }),
    ).not.toBeInTheDocument();
    expect(owner.getByRole('button', { name: 'Удалить участника «Пётр»' })).toBeInTheDocument();
    expect(owner.getByRole('button', { name: 'Пригласить по ссылке' })).toBeInTheDocument();
    expect(owner.getByText('Приглашения')).toBeInTheDocument();
    expect(owner.getByText('Активных приглашений нет.')).toBeInTheDocument();
    expect(owner.getByRole('button', { name: 'Закрыть' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, INVITES_URL)).toHaveLength(1);
    await user.click(owner.getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Участник «Семейного»: только чтение.
    const member = await openMembers(user, 'Семейный');
    await waitFor(() => expect(rowNames()).toEqual(['Иван Петров', 'Пётр', 'Анна']));
    expect(member.queryByRole('button', { name: 'Пригласить по ссылке' })).not.toBeInTheDocument();
    expect(member.queryByRole('button', { name: /^Удалить участника/ })).not.toBeInTheDocument();
    expect(member.queryByRole('button', { name: /^Отозвать приглашение/ })).not.toBeInTheDocument();
    expect(member.queryByText('Приглашения')).not.toBeInTheDocument();
    expect(member.getByRole('button', { name: 'Закрыть' })).toBeInTheDocument();
    // Единственный запрос к приглашениям — счёта-владельца; общего счёта не было.
    expect(requestsTo(fetchMock, INVITES_URL)).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/invites'))).toHaveLength(
      1,
    );
  });

  it('Приглашение: создать (двойной клик — один запрос), скопировать, показать один раз, отозвать', async () => {
    const fetchMock = ownerResponses(
      invitesResponse([]),
      inviteCreatedResponse(),
      invitesResponse([INVITE]),
      emptyResponse(204),
      invitesResponse([]),
    );
    // userEvent.setup() ставит собственную заглушку буфера — нашу ставим после него.
    const user = userEvent.setup();
    const writeText = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const restoreClipboard = stubClipboard(writeText);
    try {
      const { queryClient } = renderAccountApp();
      await screen.findByText('Карта');
      await openMembers(user);
      await screen.findByText('Активных приглашений нет.');
      const step = fetchMock.mock.calls.length;

      await user.dblClick(withinDialog().getByRole('button', { name: 'Пригласить по ссылке' }));

      // Вид ссылки: единственная ссылка — веб-адрес источника (Telegram-ссылки нет), срок,
      // предупреждение, «Скопировать».
      expect(await screen.findByText('Ссылка приглашения')).toBeInTheDocument();
      const link = `${window.location.origin}/join/t`;
      expect(screen.getByText(link)).toHaveClass('sharing-link');
      expect(dialog().querySelectorAll('.sharing-link')).toHaveLength(1);
      expect(dialog().textContent).not.toMatch(/t\.me\/|startapp=/);
      expect(
        screen.getByText(`Ссылка действует до ${formatInviteMoment(INVITE.expires_at)}`),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Ссылка показывается только один раз. Скопируйте её сейчас: позже показать её снова будет нельзя.',
        ),
      ).toBeInTheDocument();
      expect(calls(fetchMock, step)).toEqual([`POST ${INVITES_URL}`, `GET ${INVITES_URL}`]);
      expect(
        screen.queryByRole('button', { name: 'Пригласить по ссылке' }),
      ).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Скопировать' }));
      expect(await screen.findByText('Ссылка скопирована')).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(link);

      // «Готово»: ссылка и токен исчезли, в списке — строка без ссылки; записи мутации с токеном в кэше нет.
      await user.click(screen.getByRole('button', { name: 'Готово' }));
      expect(screen.queryByText('Ссылка приглашения')).not.toBeInTheDocument();
      expect(
        withinDialog().getByText(`Создано ${formatInviteMoment(INVITE.created_at)}`),
      ).toBeInTheDocument();
      expect(dialog().textContent).not.toContain(link);
      expect(dialog().textContent).not.toMatch(/\/join\//);
      await waitFor(() =>
        expect(
          queryClient
            .getMutationCache()
            .getAll()
            .filter((mutation) => JSON.stringify(mutation.state.data ?? {}).includes('"t"')),
        ).toEqual([]),
      );

      // Отзыв: DELETE, после 204 строки нет.
      await user.click(
        withinDialog().getByRole('button', { name: /^Отозвать приглашение, созданное/ }),
      );
      await waitFor(() =>
        expect(screen.getByText('Активных приглашений нет.')).toBeInTheDocument(),
      );
      expect(calls(fetchMock, step)).toEqual([
        `POST ${INVITES_URL}`,
        `GET ${INVITES_URL}`,
        `DELETE ${INVITES_URL}/${INVITE.id}`,
        `GET ${INVITES_URL}`,
      ]);
    } finally {
      restoreClipboard();
    }
  });

  it('Удаление участника: подтверждение с предупреждением об отзыве приглашений, «Отмена» и Escape — назад к списку без запроса, «Удалить» дважды — один DELETE; 404 — «Этот участник уже удалён из счёта.»', async () => {
    const fetchMock = ownerResponses(
      // Открытие: есть активное приглашение.
      invitesResponse([INVITE]),
      emptyResponse(204),
      membersResponse([MEMBERS[0]!, MEMBERS[2]!]),
      invitesResponse([]),
      // Удаление уже удалённой Анны.
      jsonResponse({ detail: 'Not Found' }, 404),
      membersResponse([MEMBERS[0]!, MEMBERS[2]!]),
      invitesResponse([]),
      jsonResponse(OWNER_ACCOUNTS, 200),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    const opened = await openMembers(user);
    await opened.findByText(`Создано ${formatInviteMoment(INVITE.created_at)}`);
    let step = fetchMock.mock.calls.length;

    await user.click(opened.getByRole('button', { name: 'Удалить участника «Пётр»' }));
    expect(screen.getByText('Удалить участника')).toBeInTheDocument();
    expect(
      screen.getByText('Удалить участника «Пётр»? Доступ к счёту будет закрыт.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Действующие приглашения счёта будут отозваны — тем, кто ещё не присоединился по ссылке, понадобятся новые ссылки.',
      ),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls).toHaveLength(step);

    // «Отмена» — назад к списку без запроса.
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.queryByText('Удалить участника «Пётр»?')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls).toHaveLength(step);

    // Escape в подтверждении — то же, что «Отмена»: окно не закрывается, показан список участников.
    await user.click(screen.getByRole('button', { name: 'Удалить участника «Пётр»' }));
    expect(
      screen.getByText('Удалить участника «Пётр»? Доступ к счёту будет закрыт.'),
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByText('Удалить участника «Пётр»?')).not.toBeInTheDocument();
    expect(withinDialog().getByRole('button', { name: 'Удалить участника «Анна»' })).toBeEnabled();
    expect(
      withinDialog().getByRole('button', { name: 'Пригласить по ссылке' }),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls).toHaveLength(step);

    // «Удалить» дважды — один DELETE; после 204 списки обновлены.
    await user.click(screen.getByRole('button', { name: 'Удалить участника «Пётр»' }));
    await user.dblClick(screen.getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(screen.getByText('Активных приглашений нет.')).toBeInTheDocument());
    expect(calls(fetchMock, step)).toEqual([
      `DELETE ${MEMBERS_URL}/${PYOTR.user_id}`,
      `GET ${MEMBERS_URL}`,
      `GET ${INVITES_URL}`,
    ]);
    expect(screen.queryByText('Удалить участника «Пётр»?')).not.toBeInTheDocument();
    await waitFor(() => expect(rowNames()).toEqual(['Иван Петров', 'Анна']));

    // 404: участник уже удалён — «Удалить» недоступна, «Отмена» доступна, участники обновлены.
    step = fetchMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Удалить участника «Анна»' }));
    await user.click(screen.getByRole('button', { name: 'Удалить' }));
    expect(await screen.findByText('Этот участник уже удалён из счёта.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Удалить' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, step)).toHaveLength(4));
    expect(calls(fetchMock, step)).toEqual([
      `DELETE ${MEMBERS_URL}/${MEMBERS[2]!.user_id}`,
      `GET ${MEMBERS_URL}`,
      `GET ${INVITES_URL}`,
      `GET ${LIST}`,
    ]);
  });

  it('Отказы: предел приглашений (409) — без «Повторить» и со списком; нет связи при создании — общее сообщение и «Повторить» (один новый запрос)', async () => {
    const fetchMock = ownerResponses(
      invitesResponse([]),
      jsonResponse({ detail: 'Too many active invites' }, 409),
      invitesResponse([INVITE]),
      new TypeError('Failed to fetch'),
      inviteCreatedResponse(),
      invitesResponse([INVITE]),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openMembers(user);
    await screen.findByText('Активных приглашений нет.');
    let step = fetchMock.mock.calls.length;

    await user.click(withinDialog().getByRole('button', { name: 'Пригласить по ссылке' }));
    expect(
      await screen.findByText('Слишком много активных приглашений. Отзовите одно из существующих.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(screen.queryByText('Ссылка приглашения')).not.toBeInTheDocument();
    expect(
      screen.getByText(`Создано ${formatInviteMoment(INVITE.created_at)}`),
    ).toBeInTheDocument();
    expect(calls(fetchMock, step)).toEqual([`POST ${INVITES_URL}`, `GET ${INVITES_URL}`]);
    expect(screen.getByRole('button', { name: 'Пригласить по ссылке' })).toBeEnabled();

    step = fetchMock.mock.calls.length;
    await user.click(withinDialog().getByRole('button', { name: 'Пригласить по ссылке' }));
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Ссылка приглашения')).toBeInTheDocument();
    expect(calls(fetchMock, step)).toEqual([
      `POST ${INVITES_URL}`,
      `POST ${INVITES_URL}`,
      `GET ${INVITES_URL}`,
    ]);
  });

  it('Загрузка списков ответила 403: действия владельца недоступны до закрытия окна, список счетов обновлён', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse({ detail: 'Forbidden' }, 403),
      jsonResponse({ detail: 'Forbidden' }, 403),
      accountsResponse(OWNER_ACCOUNTS),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    await openMembers(userEvent.setup());

    // Оба списка сообщили о потерянном праве управления — без «Повторить» и без действий владельца.
    expect(
      await screen.findAllByText('Управлять участниками счёта может только его владелец.'),
    ).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(withinDialog().getByRole('button', { name: 'Пригласить по ссылке' })).toBeDisabled();
    expect(
      withinDialog().queryByRole('button', { name: /^Удалить участника/ }),
    ).not.toBeInTheDocument();
    expect(withinDialog().getByRole('button', { name: 'Закрыть' })).toBeEnabled();
    // Право управления потеряно — строка счёта могла устареть: список счетов перечитан.
    await waitFor(() =>
      expect(calls(fetchMock, 1)).toEqual([
        `GET ${MEMBERS_URL}`,
        `GET ${INVITES_URL}`,
        `GET ${LIST}`,
      ]),
    );
  });

  it('Фокус, цели нажатия и доступность: после «Закрыть» фокус — на действии строки; классы целей не менее 44 px; тексты для вспомогательных технологий — русские; заголовок один; длинная ссылка показана целиком', async () => {
    const longToken = 'x'.repeat(69);
    ownerResponses(
      invitesResponse([]),
      inviteCreatedResponse({ ...INVITE, token: longToken }),
      invitesResponse([]),
    );
    const disableFocusTrap = enableFocusTrap();
    try {
      renderAccountApp();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      const trigger = screen.getByRole('button', { name: 'Участники счёта «Наличные»' });
      await user.click(trigger);
      await screen.findByText('Активных приглашений нет.');
      await user.click(withinDialog().getByRole('button', { name: 'Пригласить по ссылке' }));
      const longLink = `${window.location.origin}/join/${longToken}`;
      expect(await screen.findByText(longLink)).toHaveTextContent(longLink);
      expect(screen.getByText(longLink)).toHaveClass('sharing-link');

      // Каждое действие-значок и каждая текстовая кнопка окна — с классами целей нажатия.
      const iconActions = withinDialog().getAllByRole('button');
      for (const button of iconActions) expect(button).toHaveClass('accounts-dialog__button');
      await user.click(withinDialog().getByRole('button', { name: 'Готово' }));
      const removeActions = withinDialog().getAllByRole('button', { name: /^Удалить участника/ });
      expect(removeActions).toHaveLength(2);
      for (const button of removeActions) expect(button).toHaveClass('accounts-row__action');
      const actionRule = cssRule(shellCss(), '.accounts-row__action');
      expect(pixels(actionRule, 'min-width')).toBeGreaterThanOrEqual(44);
      expect(pixels(actionRule, 'min-height')).toBeGreaterThanOrEqual(44);
      const buttonRule = cssRule(shellCss(), '.accounts-dialog__button');
      expect(pixels(buttonRule, 'min-height')).toBeGreaterThanOrEqual(44);
      // Ссылка переносится; фиксированных ширин больше экрана в стилях нет.
      expect(cssRule(shellCss(), '.sharing-link')).toMatch(/overflow-wrap:\s*anywhere/);
      expect(cssRule(shellCss(), '.sharing-link')).toMatch(/user-select:\s*all/);

      // При открытом окне: вспомогательные тексты русские, заголовков h2–h6 и второго h1 нет.
      expect(englishAssistiveText(document.body)).toEqual([]);
      expect(screen.getAllByRole('heading')).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();

      await user.click(withinDialog().getByRole('button', { name: 'Закрыть' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(trigger).toHaveFocus());
    } finally {
      disableFocusTrap();
    }
  });
});
