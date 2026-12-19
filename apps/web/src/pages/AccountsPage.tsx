import { Typography } from 'antd';

/** Заглушка: список счетов появится в изменении `accounts-fe`. К API не обращается. */
export function AccountsPage() {
  return (
    <section aria-labelledby="accounts-title">
      <Typography.Title level={4} id="accounts-title">
        Счета
      </Typography.Title>
      <Typography.Paragraph>Здесь будет список счетов.</Typography.Paragraph>
    </section>
  );
}
