import { mapEvent, notificationInput, type NotificationMapEntry } from './map-event.js';

export const walletNotificationEvents: NotificationMapEntry[] = [
  mapEvent(
    'wallet.withdrawal.approved',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'withdrawal.approved',
        params: { amount: p.amount, currency: p.currency },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'withdrawalApproved',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.withdrawal.rejected',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'withdrawal.rejected',
        params: { amount: p.amount, currency: p.currency, reason: p.reason || null },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'withdrawalRejected',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
          reason: p.reason,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.withdrawal.requested',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'withdrawal.requested',
        params: { amount: p.amount, currency: p.currency },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'securityWithdrawalRequested',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.withdrawal.completed',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'withdrawal.completed',
        params: { amount: p.amount, currency: p.currency },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'withdrawalCompleted',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.withdrawal.failed',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'withdrawal.failed',
        params: { amount: p.amount, currency: p.currency, reasonCode: p.reason?.code ?? null },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'withdrawalFailed',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
          reasonCode: p.reason?.code ?? null,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.deposit.completed',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'deposit.completed',
        params: { amount: p.amount, currency: p.currency },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'depositCompleted',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
        },
      }),
    },
  ),

  mapEvent(
    'wallet.deposit.held',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'deposit.held',
        params: { amount: p.amount, currency: p.currency },
        data: { transactionId: p.transactionId },
      }),
    {
      email: (p, occurredAt) => ({
        key: 'depositHeld',
        data: {
          amount: p.amount,
          currency: p.currency,
          transactionId: p.transactionId,
          occurredAt,
        },
      }),
    },
  ),

  mapEvent('wallet.manual_adjustment.created', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'balance.adjusted',
      params: { direction: p.direction, amount: p.amount, currency: p.currency },
      data: { transactionId: p.transactionId },
    }),
  ),
];
