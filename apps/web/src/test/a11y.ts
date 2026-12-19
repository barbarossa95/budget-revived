const LATIN_LETTERS = /[A-Za-z]/;

/**
 * Тексты на латинице, которые вспомогательные технологии читают с «невидимых» частей
 * интерфейса: подписи (`aria-label`, `title`) и заголовки SVG (`<title>`). Элементы,
 * скрытые от вспомогательных технологий (`aria-hidden="true"` у самого элемента или
 * у предка), не учитываются.
 *
 * Возвращает список найденных текстов; для страницы на русском он должен быть пуст.
 */
export const englishAssistiveText = (container: HTMLElement): string[] => {
  const isHiddenFromAt = (element: Element): boolean =>
    element.closest('[aria-hidden="true"]') !== null;

  const labels = [...container.querySelectorAll('[aria-label], [title]')]
    .filter((element) => !isHiddenFromAt(element))
    .flatMap((element) => [element.getAttribute('aria-label'), element.getAttribute('title')])
    .filter((label): label is string => label !== null);

  const svgTitles = [...container.querySelectorAll('svg title')].map(
    (title) => title.textContent ?? '',
  );

  return [...labels, ...svgTitles].filter((text) => LATIN_LETTERS.test(text));
};
