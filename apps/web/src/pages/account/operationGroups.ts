import type {
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';

/*
 * Группы операций экрана счёта: порядок вкладок, подписи и правила, которые зависят
 * от группы. Значения групп — из сгенерированного клиента (индексный доступ к ответу
 * операции), а не имена его перечислений.
 */

export type OperationGroup = OperationResponse['group'];

/** Цель перехода — поле `to` тела перехода контракта: только «Запланировано» и «Куплено». */
type TransitionTarget = OperationTransitionRequest['to'];

/** Подписи групп — текст вкладок и пунктов выбора группы в окне. */
const GROUP_LABELS = {
  purchased: 'Куплено',
  planned: 'Запланировано',
  candidate: 'Кандидат',
} as const satisfies Record<OperationGroup, string>;

interface OperationGroupEntry {
  readonly group: OperationGroup;
  readonly label: string;
}

/**
 * Группы в порядке вкладок экрана: «Куплено», «Запланировано», «Кандидат».
 * `as const` сохраняет буквальные типы групп при обходе.
 */
export const OPERATION_GROUPS = [
  { group: 'purchased', label: GROUP_LABELS.purchased },
  { group: 'planned', label: GROUP_LABELS.planned },
  { group: 'candidate', label: GROUP_LABELS.candidate },
] as const satisfies readonly OperationGroupEntry[];

/** Вкладка без параметра группы в адресе (и при негодном значении параметра). */
export const DEFAULT_GROUP: OperationGroup = 'purchased';

/** Значение параметра адреса `group` — одна из групп контракта. */
export const isOperationGroup = (value: string | null): value is OperationGroup =>
  OPERATION_GROUPS.some(({ group }) => group === value);

/** Подпись группы. */
export const groupLabel = (group: OperationGroup): string => GROUP_LABELS[group];

/** Купленной и запланированной операции нужна дата; у кандидата даты может не быть. */
export const requiresDate = (group: OperationGroup): boolean =>
  group === 'purchased' || group === 'planned';

/**
 * Переходы одним нажатием — только вперёд: «Кандидат» → «Запланировано»,
 * «Запланировано» → «Куплено». Ключ — группа строки, значение — цель перехода;
 * у купленной операции перехода нет.
 */
export const TRANSITION_TARGET = {
  candidate: 'planned',
  planned: 'purchased',
} as const satisfies Partial<Record<OperationGroup, TransitionTarget>>;

const TRANSITION_LABELS: Record<TransitionTarget, string> = {
  planned: 'В запланировано',
  purchased: 'В куплено',
};

/** Текст кнопки перехода к цели `to`. */
export const transitionLabel = (to: TransitionTarget): string => TRANSITION_LABELS[to];
