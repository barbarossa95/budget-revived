import { Typography } from 'antd';

import { PageTitle } from '../app/PageTitle';

/** Заглушка: список счетов появится в изменении `accounts-fe`. К API не обращается. */
export function AccountsPage() {
  return (
    <section aria-labelledby="accounts-title">
      <PageTitle id="accounts-title">Счета</PageTitle>
      <Typography.Paragraph>Здесь будет список счетов.</Typography.Paragraph>
    </section>
  );
}
