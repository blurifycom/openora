import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type {
  MailDispatchPort,
  SmsAdapter,
  TwoFactorDeliveryMethod,
  User,
} from '@openora/core/contracts';
import { DrizzleService, maskEmail } from '@openora/core/server';
import { deliverOtp } from '../../../shared/otp.js';
import { user } from '../../schema/index.js';

export function maskPhone(phone: string): string {
  const tail = phone.slice(-2);
  return `+** *** *** ${tail}`;
}

export type TwoFactorDeliveryDeps = {
  drizzle: DrizzleService;
  mailDispatch?: MailDispatchPort;
  sms: SmsAdapter;
};

type TwoFactorDestination = {
  method: TwoFactorDeliveryMethod;
  masked: string;
};

type TwoFactorDeliveryServiceDeps = {
  drizzle: DrizzleService;
  mailDispatch?: MailDispatchPort;
  sms: SmsAdapter;
  lastFailure: Map<string, unknown>;
};

function takeFailure(deps: TwoFactorDeliveryServiceDeps, userId: User['id']): unknown {
  const failure = deps.lastFailure.get(userId);
  deps.lastFailure.delete(userId);
  return failure;
}

async function describeDestination(
  deps: TwoFactorDeliveryServiceDeps,
  userId: User['id'],
): Promise<TwoFactorDestination | undefined> {
  const row = await findAccount(deps, userId);
  if (!row?.twoFactorMethod || row.twoFactorMethod === 'app') {
    return undefined;
  }
  if (row.twoFactorMethod === 'email') {
    return { method: 'email', masked: maskEmail(row.email) };
  }
  return row.phoneVerified && row.phoneNumber
    ? { method: 'sms', masked: maskPhone(row.phoneNumber) }
    : undefined;
}

async function deliver(
  deps: TwoFactorDeliveryServiceDeps,
  args: {
    userId: User['id'];
    email: string;
    phoneNumber: string | null;
    code: string;
  },
): Promise<void> {
  deps.lastFailure.delete(args.userId);
  try {
    await dispatch(deps, args);
  } catch (error) {
    deps.lastFailure.set(args.userId, error);
    throw error;
  }
}

async function dispatch(
  deps: TwoFactorDeliveryServiceDeps,
  args: { userId: User['id']; code: string },
): Promise<void> {
  const row = await findAccount(deps, args.userId);
  const method = row?.twoFactorMethod;
  if (method !== 'email' && method !== 'sms') {
    return;
  }

  if (method === 'sms') {
    const phone = row.phoneVerified ? row.phoneNumber : null;
    if (!phone) {
      return;
    }
    await deliverOtp(() => deps.sms.sendOtp({ to: phone, code: args.code }), {
      flow: 'two_factor',
      channel: 'sms',
      userId: args.userId,
    });
    return;
  }

  const mailDispatch = deps.mailDispatch;
  if (!mailDispatch) {
    return;
  }
  await deliverOtp(
    () =>
      mailDispatch.toUser({
        userId: args.userId,
        template: { key: 'twoFactorOtp', data: { otp: args.code } },
        idempotencyKey: `otp:twoFactorOtp:${randomUUID()}`,
      }),
    { flow: 'two_factor', channel: 'email', userId: args.userId },
  );
}

async function findAccount(deps: TwoFactorDeliveryServiceDeps, userId: User['id']) {
  const [row] = await deps.drizzle.db
    .select({
      email: user.email,
      phoneNumber: user.phoneNumber,
      phoneVerified: user.phoneVerified,
      twoFactorMethod: user.twoFactorMethod,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row;
}

export function createTwoFactorDeliveryService({
  drizzle,
  mailDispatch,
  sms,
}: TwoFactorDeliveryDeps) {
  const deps: TwoFactorDeliveryServiceDeps = {
    lastFailure: new Map<User['id'], unknown>(),
    drizzle,
    mailDispatch,
    sms,
  };
  return {
    takeFailure: (userId: User['id']) => takeFailure(deps, userId),
    describeDestination: (userId: User['id']) => describeDestination(deps, userId),
    deliver: (args: {
      userId: User['id'];
      email: string;
      phoneNumber: string | null;
      code: string;
    }) => deliver(deps, args),
  };
}

export type TwoFactorDeliveryService = ReturnType<typeof createTwoFactorDeliveryService>;
