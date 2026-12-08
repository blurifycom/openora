export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const head = local.length > 1 ? local.slice(0, 1) : '';
  return `${head}***@${domain}`;
}
