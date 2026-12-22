import { queue } from '@openora/core/contracts';

export const KYC_RESUBMISSION_NOTIFY_QUEUE = queue('kyc-resubmission-notify');
export const NOTIFICATIONS_RETENTION_PURGE_QUEUE = queue('notifications-retention-purge');
export const NOTIFICATIONS_DISPATCH_QUEUE = queue('notifications-dispatch');
export const SECURITY_ALERT_DISPATCH_QUEUE = queue('security-alert-dispatch');
