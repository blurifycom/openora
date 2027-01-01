import { asyncIteratorObject, oc } from '@orpc/contract';
import * as z from 'zod';
import { IdInputSchema, TimestampSchema, UuidSchema } from '@openora/core/contracts';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';

export const NOTIFICATION_TYPES = [
  'withdrawal.approved',
  'withdrawal.rejected',
  'kyc.resubmission_requested',
  'kyc.verification_needed',
  'social.friend_request.received',
  'social.friend_request.accepted',
  'promo.bonus.granted',
  'promo.bonus.completed',
  'promo.bonus.forfeited',
  'promo.bonus.expired',
  'promo.race.won',
  'promo.rank-challenge.won',
  'promo.rank.changed',
  'promo.streak.milestone.reached',
  'rakeback.claimable',
  'rank.reward.claimable',
  'chat.rain.received',
  'chat.donation.received',
  'chat.gift.claimed',
  'chat.gift.expired',
  'rg.limit.admin_updated',
  'deposit.completed',
  'deposit.held',
  'balance.adjusted',
  'withdrawal.requested',
  'withdrawal.completed',
  'withdrawal.failed',
  'chat.mention',
  'chat.room.ownership_transferred',
  'chat.room.scheduled_for_deletion',
  'chat.room_invite.received',
  'vip.assigned',
] as const;
export const NotificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationDataSchema = z.record(z.string(), z.string());
export type NotificationData = z.infer<typeof NotificationDataSchema>;

export const NotificationParamsSchema = z.record(z.string(), z.string());
export type NotificationParams = z.infer<typeof NotificationParamsSchema>;

export const NOTIFICATION_PARAM_KEYS = {
  'withdrawal.approved': { required: ['amount', 'currency'], optional: [] },
  'withdrawal.rejected': { required: ['amount', 'currency'], optional: ['reason'] },
  'withdrawal.requested': { required: ['amount', 'currency'], optional: [] },
  'withdrawal.completed': { required: ['amount', 'currency'], optional: [] },
  'withdrawal.failed': { required: ['amount', 'currency'], optional: ['reasonCode'] },
  'deposit.completed': { required: ['amount', 'currency'], optional: [] },
  'deposit.held': { required: ['amount', 'currency'], optional: [] },
  'balance.adjusted': { required: ['direction', 'amount', 'currency'], optional: [] },
  'promo.bonus.granted': {
    required: ['grantedAmount', 'wageringRequired', 'currency', 'source'],
    optional: ['rankBonusKind'],
  },
  'promo.bonus.completed': { required: ['amount', 'currency'], optional: [] },
  'promo.bonus.forfeited': { required: ['amount', 'currency', 'reason'], optional: [] },
  'promo.bonus.expired': { required: ['amount', 'currency'], optional: [] },
  'promo.race.won': { required: ['position', 'raceName', 'amount', 'currency'], optional: [] },
  'promo.rank-challenge.won': {
    required: ['tierName', 'currency'],
    optional: ['cashAmount', 'physicalItem'],
  },
  'promo.rank.changed': {
    required: [],
    optional: [
      'tierName',
      'currency',
      'rakebackPercent',
      'levelUpBonus',
      'dailyBonus',
      'weeklyBonus',
      'monthlyBonus',
      'dailyBonusPercent',
      'weeklyBonusPercent',
      'monthlyBonusPercent',
      'dailyNetLossPercent',
      'weeklyNetLossPercent',
      'monthlyNetLossPercent',
      'periodicBasis',
    ],
  },
  'promo.streak.milestone.reached': { required: ['day'], optional: ['amount', 'currency'] },
  'rakeback.claimable': { required: ['amount', 'currency'], optional: [] },
  'rank.reward.claimable': { required: ['kind', 'amount', 'currency'], optional: [] },
  'chat.mention': { required: [], optional: ['byUsername'] },
  'chat.room_invite.received': { required: ['inviterUsername', 'roomName'], optional: [] },
  'social.friend_request.received': { required: ['requesterUsername'], optional: [] },
  'social.friend_request.accepted': { required: ['accepterUsername'], optional: [] },
  'chat.room.ownership_transferred': { required: ['roomName'], optional: [] },
  'chat.room.scheduled_for_deletion': { required: ['roomName'], optional: [] },
  'kyc.resubmission_requested': { required: [], optional: ['reason', 'tier'] },
  'kyc.verification_needed': { required: [], optional: [] },
  'rg.limit.admin_updated': {
    required: ['period', 'limitType'],
    optional: [
      'previousAmount',
      'previousMinutes',
      'amount',
      'minutes',
      'currency',
      'previousCurrency',
    ],
  },
  'chat.rain.received': { required: ['amount', 'currency'], optional: [] },
  'chat.gift.expired': { required: ['amount', 'currency'], optional: [] },
  'chat.donation.received': {
    required: ['senderUsername', 'amount', 'currency'],
    optional: ['wageringMultiplier'],
  },
  'chat.gift.claimed': { required: ['claimerUsername', 'amount', 'currency'], optional: [] },
  'vip.assigned': { required: [], optional: [] },
} as const satisfies Record<
  NotificationType,
  { required: readonly string[]; optional: readonly string[] }
>;

export const NotificationSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  type: NotificationTypeSchema,
  params: NotificationParamsSchema.nullable(),
  data: NotificationDataSchema.nullable(),
  readAt: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type Notification = z.infer<typeof NotificationSchema>;

const NotificationInputObjectSchema = z.object({
  userId: UuidSchema,
  type: NotificationTypeSchema,
  params: NotificationParamsSchema.nullable().optional(),
  data: NotificationDataSchema.nullable().optional(),
  eventId: UuidSchema.nullable().optional(),
});

function checkParams(requireParams: boolean) {
  return (
    { type, params }: z.infer<typeof NotificationInputObjectSchema>,
    ctx: z.RefinementCtx,
  ) => {
    const { required, optional } = NOTIFICATION_PARAM_KEYS[type];
    if (!params) {
      if (requireParams && required.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['params'], message: `required for ${type}` });
      }
      return;
    }
    const allowed: readonly string[] = [...required, ...optional];
    for (const key of required.filter((k) => params[k] === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['params', key], message: `required for ${type}` });
    }
    for (const key of Object.keys(params).filter((k) => !allowed.includes(k))) {
      ctx.addIssue({ code: 'custom', path: ['params', key], message: `not declared for ${type}` });
    }
  };
}

export const CreateNotificationInputSchema = NotificationInputObjectSchema.superRefine(
  checkParams(true),
);
export type CreateNotificationInput = z.infer<typeof CreateNotificationInputSchema>;

export const QueuedNotificationInputSchema = NotificationInputObjectSchema.superRefine(
  checkParams(false),
);

export const NOTIFICATION_SORT_BY_VALUES = ['createdAt'] as const;
export const NotificationSortBySchema = z.enum(NOTIFICATION_SORT_BY_VALUES).default('createdAt');
export type NotificationSortBy = z.infer<typeof NotificationSortBySchema>;

export const NotificationCountSchema = z.object({ count: z.number() });
export type NotificationCount = z.infer<typeof NotificationCountSchema>;

export const MarkNotificationReadOutputSchema = z.object({ success: z.literal(true) });
export type MarkNotificationReadOutput = z.infer<typeof MarkNotificationReadOutputSchema>;

export const notificationsContract = {
  list: oc
    .route({ method: 'GET', path: '/notifications' })
    .input(
      PageQuerySchema.extend({
        sortBy: NotificationSortBySchema.optional(),
        sortOrder: SortOrderSchema.default('desc').optional(),
      }),
    )
    .output(paginated(NotificationSchema)),

  unreadCount: oc
    .route({ method: 'GET', path: '/notifications/unread-count' })
    .output(NotificationCountSchema),

  stream: oc
    .route({ method: 'GET', path: '/notifications/stream' })
    .output(asyncIteratorObject(NotificationSchema)),

  markRead: oc
    .route({ method: 'POST', path: '/notifications/{id}/read' })
    .input(IdInputSchema)
    .output(MarkNotificationReadOutputSchema),

  markAllRead: oc
    .route({ method: 'POST', path: '/notifications/read-all' })
    .output(NotificationCountSchema),
};
