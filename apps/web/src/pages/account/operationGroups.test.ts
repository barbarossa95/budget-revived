import {
  DEFAULT_GROUP,
  OPERATION_GROUPS,
  TRANSITION_TARGET,
  groupLabel,
  isOperationGroup,
  requiresDate,
  transitionLabel,
} from './operationGroups';

it('порядок и подписи групп; значение вне контракта не группа; дата нужна «Куплено» и «Запланировано»; переходы — только вперёд', () => {
  const labels = ['Куплено', 'Запланировано', 'Кандидат'];
  expect(OPERATION_GROUPS.map(({ group }) => group)).toEqual(['purchased', 'planned', 'candidate']);
  expect(OPERATION_GROUPS.map(({ label }) => label)).toEqual(labels);
  expect(OPERATION_GROUPS.map(({ group }) => groupLabel(group))).toEqual(labels);
  expect(groupLabel(DEFAULT_GROUP)).toBe('Куплено');
  expect(isOperationGroup('planned')).toBe(true);
  expect(isOperationGroup('done')).toBe(false);
  expect(isOperationGroup(null)).toBe(false);
  expect(OPERATION_GROUPS.map(({ group }) => requiresDate(group))).toEqual([true, true, false]);
  expect(TRANSITION_TARGET).toEqual({ candidate: 'planned', planned: 'purchased' });
  expect(transitionLabel('planned')).toBe('В запланировано');
  expect(transitionLabel('purchased')).toBe('В куплено');
});
