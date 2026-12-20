/**
 * Копирование текста в буфер обмена: Clipboard API, а при его отсутствии, отказе или
 * исключении — запасный способ через временное поле и `document.execCommand('copy')`.
 * Результат — `true`, только если один из способов выполнен без отказа; исключения наружу
 * не выходят. Модуль не зависит от React.
 *
 * Запасное поле добавляется внутрь открытого окна (первый `.ant-modal` в документе), а без
 * окна — в `document.body`: ловушка фокуса antd возвращает в окно фокус с любого элемента
 * вне его, и выделение на внешнем поле терялось бы до копирования.
 */

/** Невидимое поле только для чтения с текстом — на время запасного копирования. */
const copyByExecCommand = (text: string): boolean => {
  const field = document.createElement('textarea');
  field.setAttribute('readonly', '');
  field.value = text;
  field.style.position = 'fixed';
  field.style.top = '0';
  field.style.left = '0';
  field.style.opacity = '0';
  const container = document.querySelector('.ant-modal') ?? document.body;
  container.append(field);
  try {
    field.select();
    field.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } finally {
    field.remove();
  }
};

export const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard !== undefined) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API отказал (нет разрешения, нестабильный контекст) — запасный способ.
  }
  try {
    return copyByExecCommand(text);
  } catch {
    return false;
  }
};
