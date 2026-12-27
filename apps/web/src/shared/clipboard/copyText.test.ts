import { copyText } from './copyText';

/** Ссылка-приглашение — текст, который окно совместного доступа даёт скопировать. */
const LINK = 'http://localhost:3000/join/t';

/** Ставит или убирает `navigator.clipboard` (в jsdom его нет) и возвращает снятие заглушки. */
const stubClipboard = (writeText: (() => Promise<void>) | undefined): (() => void) => {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText === undefined ? undefined : { writeText },
    configurable: true,
  });
  return () => {
    Reflect.deleteProperty(navigator, 'clipboard');
  };
};

/** Ставит `document.execCommand` (в jsdom его нет) и возвращает снятие заглушки. */
const stubExecCommand = (execCommand: (command: string) => boolean): (() => void) => {
  document.execCommand = execCommand;
  return () => {
    Reflect.deleteProperty(document, 'execCommand');
  };
};

it('Clipboard API: записана ссылка и результат true; без буфера — execCommand с полем внутри открытого окна; оба отказа — false без исключения', async () => {
  // Clipboard API доступен: записан показанный текст.
  const writeText = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard(writeText);
  try {
    await expect(copyText(LINK)).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith(LINK);
  } finally {
    restoreClipboard();
  }

  // Clipboard API нет: запасный способ, поле — внутри открытого окна, а не снаружи.
  const modal = document.createElement('div');
  modal.className = 'ant-modal';
  document.body.append(modal);
  let fieldInsideModal = false;
  const execCommand = vi.fn((command: string): boolean => {
    fieldInsideModal = modal.querySelector('textarea') !== null;
    return command === 'copy';
  });
  const restoreExecCommand = stubExecCommand(execCommand);
  try {
    await expect(copyText(LINK)).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(fieldInsideModal).toBe(true);
    // Поле снято после копирования.
    expect(document.querySelector('textarea')).toBeNull();
  } finally {
    restoreExecCommand();
    modal.remove();
  }

  // Оба способа отказали: false, исключения наружу нет.
  const rejecting = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('NotAllowedError'));
  const restoreRejecting = stubClipboard(rejecting);
  const restoreRefusing = stubExecCommand(() => false);
  try {
    await expect(copyText(LINK)).resolves.toBe(false);
    expect(rejecting).toHaveBeenCalledWith(LINK);
  } finally {
    restoreRejecting();
    restoreRefusing();
  }
});
