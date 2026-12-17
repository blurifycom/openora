import type { DomainEventName } from '@openora/core/contracts';
import type { SUBSCRIBED_TOPICS } from './subscribed-topics.js';

type NotSubscribedTopic = Exclude<DomainEventName, (typeof SUBSCRIBED_TOPICS)[number]>;

export type AuditCoverage =
  | { kind: 'atSource'; writer: string; reason: string }
  | { kind: 'exempt'; reason: string };

export const AUDIT_COVERAGE_GAPS = {
  'identity.authentication.succeeded': {
    kind: 'exempt',
    reason:
      'emitted beside identity.user.login / phone_login / 2fa.verified, which are audited; a second row would only repeat the sign-in',
  },
  'wallet.deposit.held': {
    kind: 'atSource',
    writer: 'WalletService credits the deposit via recordReconciliationFindingInTransaction',
    reason:
      'a held_deposit reconciliation finding (amount, currency, hold reason, transaction id) commits with the hold',
  },
  'wallet.withdrawal.failed': {
    kind: 'atSource',
    writer: 'WalletService.finalizeFailedWithdrawal via recordInTransaction',
    reason: 'joins the refund credit transaction; a subscription would write a second row',
  },
  'wallet.manual_adjustment.created': {
    kind: 'atSource',
    writer: 'WalletService manual adjustment via recordInTransaction',
    reason: 'joins the balance mutation, with the balance before and after',
  },
  'wallet.manual_adjustment.requested': {
    kind: 'atSource',
    writer: 'WalletService.manualAdjust via recordInTransaction',
    reason:
      'joins the held ledger row, with the amount in the pivot currency the threshold compared',
  },
  'wallet.manual_adjustment.approved': {
    kind: 'atSource',
    writer: 'WalletService.approveManualAdjustment via recordInTransaction',
    reason: 'joins the balance mutation the approval applies, beside its created row',
  },
  'wallet.manual_adjustment.rejected': {
    kind: 'atSource',
    writer: 'WalletService.rejectManualAdjustment via recordInTransaction',
    reason: 'joins the status change that closes the held row, with the rejecting reason',
  },
  'identity.play_eligibility.changed': {
    kind: 'exempt',
    reason:
      'a projection feed for the ledger; the change behind it is audited as the RG exclusion, the player status change or the account (de)activation that wrote it',
  },
  'identity.session.seen': {
    kind: 'exempt',
    reason:
      'presence forwarded by a process that may not write the session table; it records that a live session was used, not a change to it',
  },
  'identity.play_eligibility.repair_requested': {
    kind: 'exempt',
    reason:
      'a request from the ledger that identity re-publish its play eligibility; the re-publish it causes is the projection feed, and the change behind that is audited where it was made',
  },
  'compliance.rg_limits.repair_requested': {
    kind: 'exempt',
    reason:
      'a request from the ledger that compliance re-publish its limits; the re-publish it causes is the projection feed, and the change behind that is audited as the rg.limit.* event that wrote it',
  },
  'compliance.rg_limits.changed': {
    kind: 'exempt',
    reason:
      'a projection feed for the ledger; the change behind it is audited as the rg.limit.* event or the profile update that wrote it, and a re-publish on sign-in or on the sign-out and expiry heal follows a session change identity records itself',
  },
  'gaming.ledger_game.projected': {
    kind: 'exempt',
    reason:
      'a projection feed for the round ledger; the catalogue change behind it is audited as gaming.game.updated or by the importer that wrote it',
  },
  'wallet.balance.changed': {
    kind: 'exempt',
    reason:
      'derived from a wallet_transaction ledger row on every bet, win and credit; the ledger is the record, not the audit log',
  },
  'wallet.swap.completed': {
    kind: 'atSource',
    writer: 'SwapService via recordInTransaction',
    reason: 'joins the ledger rows of both legs',
  },
  'wallet.turnover.cleared': {
    kind: 'atSource',
    writer: 'TurnoverService.clear via recordInTransaction',
    reason:
      'joins the clear, with the staff actor, reason, cleared entries and the requirement before and after',
  },
  'wallet.turnover.met': {
    kind: 'exempt',
    reason:
      'derived from the counted stakes on wallet_transaction and the wallet_turnover row; the ledger is the record',
  },
  'promo.bonus.granted': {
    kind: 'atSource',
    writer: 'GrantService.grant via recordInTransaction',
    reason: 'joins the grant row and its opening ledger entry',
  },
  'promo.bonus.activated': {
    kind: 'atSource',
    writer: 'GrantLifecycleService.activate via recordInTransaction',
    reason: 'joins the status change that starts the grant',
  },
  'promo.bonus.completed': {
    kind: 'atSource',
    writer: 'WalletCommandsService.convertBonus via recordInTransaction (promo.bonus.converted)',
    reason: 'the conversion that moves the money is audited with the balance before and after',
  },
  'promo.bonus.forfeited': {
    kind: 'atSource',
    writer: 'GrantLifecycleService.close via recordInTransaction',
    reason: 'joins the status change that takes the grant away',
  },
  'promo.bonus.expired': {
    kind: 'atSource',
    writer: 'GrantLifecycleService.close via recordInTransaction',
    reason: 'joins the status change that takes the grant away',
  },
  'promo.streak.milestone.reached': {
    kind: 'exempt',
    reason:
      'an invitation to claim, no money moves; the claim is audited by StreakPayoutService (promo.streak.milestone.claimed)',
  },
  'promo.rakeback.claimable': {
    kind: 'exempt',
    reason:
      'an invitation to claim, no money moves; the payout is audited by RakebackClaimService (promo.rakeback.claimed / promo.rakeback.auto_paid)',
  },
  'promo.rank.reward.claimable': {
    kind: 'exempt',
    reason:
      'an invitation to claim, no money moves; the reward row is the record and the payout is audited by RankRewardClaimService (promo.rank_reward.claimed / promo.rank_reward.auto_paid)',
  },
  'promo.rank.reward.claimed': {
    kind: 'atSource',
    writer:
      'RankRewardClaimService via recordInTransaction (promo.rank_reward.claimed / promo.rank_reward.auto_paid)',
    reason: 'joins the cash credit and the reward row flip; this topic is the announcement',
  },
  'promo.rank.changed': {
    kind: 'atSource',
    writer: 'RankService via recordInTransaction',
    reason: 'the tier move is audited when it happens; this topic only announces it later',
  },
  'promo.race.settled': {
    kind: 'exempt',
    reason:
      'declared with no publisher; settlement is audited per payout by RacePayoutService (promo.race.payout.settled)',
  },
  'promo.race.won': {
    kind: 'atSource',
    writer: 'RacePayoutService via recordManyInTransaction (promo.race.payout.settled)',
    reason: 'joins the prize credit; this topic is the after-commit announcement',
  },
  'promo.rank-challenge.won': {
    kind: 'atSource',
    writer: 'RankChallengePayoutService via recordInTransaction (promo.rankChallenge.settled)',
    reason: 'joins the claim settlement and any cash credit; this topic is the announcement',
  },
  'chat.message.sent': {
    kind: 'exempt',
    reason:
      'one per chat message; the message row is the record and moderation actions are audited',
  },
  'chat.system_message.upserted': {
    kind: 'exempt',
    reason:
      'carries a chat card to the chat service; the command that wrote it audits its own money movement',
  },
  'chat.context_room.command_issued': {
    kind: 'atSource',
    writer: 'ChatContextRoomService via recordInTransaction, when chat applies the command',
    reason:
      'carries a context room write to the chat service, which audits the room, member and close rows it writes',
  },
  'chat.room.member.removed': {
    kind: 'atSource',
    writer: 'ChatRoomMembershipService and ChatContextRoomService via recordInTransaction',
    reason: 'joins the removal row; this topic is the after-commit announcement',
  },
  'chat.private_room.purged': {
    kind: 'atSource',
    writer: 'ChatRoomPurgeService via recordInTransaction',
    reason: 'written before the room is deleted, in the same transaction',
  },
  'compliance.game-geo-rules.bulk_updated': {
    kind: 'atSource',
    writer: 'ComplianceService via recordInTransaction',
    reason: 'joins the rule writes and keeps the removed rules in `before`',
  },
  'tag.withdrawal.screened': {
    kind: 'exempt',
    reason:
      'a verdict that screening ran; the withdrawal_review tag it may follow is audited when it commits, a screener hold it carries writes wallet.withdrawal.held, and an auto-approval it leads to writes wallet.withdrawal.auto_approved',
  },
  'wallet.withdrawal.requeued': {
    kind: 'atSource',
    writer: 'WalletService via recordInTransaction',
    reason: 'joins the status flip back to pending; this topic is the announcement',
  },
  'sportsbook.bet.placed': {
    kind: 'atSource',
    writer: 'SportsbookLedger.announceBet via recordInTransaction',
    reason:
      'joins the bet state change and its event; an align step writes sportsbook.bet.aligned instead',
  },
  'sportsbook.bet.accepted': {
    kind: 'atSource',
    writer: 'SportsbookLedger.announceBet via recordInTransaction',
    reason:
      'joins the bet state change and its event; an align step writes sportsbook.bet.aligned instead',
  },
  'sportsbook.bet.cancelled': {
    kind: 'atSource',
    writer: 'SportsbookLedger.announceBet via recordInTransaction',
    reason:
      'joins the bet state change and its event; an align step writes sportsbook.bet.aligned instead',
  },
  'sportsbook.bet.settled': {
    kind: 'atSource',
    writer: 'SportsbookLedger.announceBet via recordInTransaction',
    reason:
      'joins the bet state change and its event; an align step writes sportsbook.bet.aligned instead',
  },
  'sportsbook.bet.reopened': {
    kind: 'atSource',
    writer: 'SportsbookLedger.announceBet via recordInTransaction',
    reason:
      'joins the bet state change and its event; an align step writes sportsbook.bet.aligned instead',
  },
  'sportsbook.restriction.changed': {
    kind: 'atSource',
    writer: 'SportsbookRestriction via recordInTransaction',
    reason:
      'joins the restriction write and the sessions it revokes; the event carries auditRecorded',
  },
  'sportsbook.debt.changed': {
    kind: 'atSource',
    writer: 'SportsbookDebt.writeAudit via recordInTransaction',
    reason: 'joins the debt write, last in the transaction; the event carries auditRecorded',
  },
  'player.account_manager.changed': {
    kind: 'atSource',
    writer: 'AccountManagerService via recordInTransaction (admin.player.account_manager_changed)',
    reason: 'joins the assignment write with the previous and next manager',
  },
  'support_chat.customer.linked': {
    kind: 'atSource',
    writer: 'SupportChat via recordInTransaction',
    reason: 'joins the customer link row',
  },
} as const satisfies Record<NotSubscribedTopic, AuditCoverage>;
