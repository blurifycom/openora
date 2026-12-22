import type {
  AdminUserDirectory,
  AdminWalletReporting,
  AdminGameReporting,
  AdminPlayerActivity,
  AdminRoleAssignmentDirectory,
} from '@openora/core/contracts';
import type { PlayerActivityFilter } from '../contract/index.js';

export type BackofficeDeps = {
  users: AdminUserDirectory;
  reporting: AdminWalletReporting;
  gameReporting: AdminGameReporting;
  playerActivity: AdminPlayerActivity;
  roleAssignments: AdminRoleAssignmentDirectory;
};

export async function getBackofficeStats(deps: BackofficeDeps) {
  const [totalUsers, totals] = await Promise.all([deps.users.count(), deps.reporting.totals()]);
  return {
    totalUsers,
    activeUsers: totalUsers,
    totalDeposits: totals.deposits,
    totalWithdrawals: totals.withdrawals,
    totalBonusClaimed: '0',
  };
}

export async function getPlayerActivity(deps: BackofficeDeps, filter: PlayerActivityFilter) {
  const portFilter = {
    dateFrom: filter.dateFrom ? new Date(filter.dateFrom) : undefined,
    dateTo: filter.dateTo ? new Date(filter.dateTo) : undefined,
  };
  const [registrationsOverTime, activeUsersTrend, sevenDay, thirtyDay] = await Promise.all([
    deps.playerActivity.getRegistrationsOverTime(portFilter),
    deps.playerActivity.getActiveUsersTrend(portFilter),
    deps.playerActivity.getRetentionCohorts(portFilter, 7),
    deps.playerActivity.getRetentionCohorts(portFilter, 30),
  ]);
  return { registrationsOverTime, activeUsersTrend, retention: { sevenDay, thirtyDay } };
}
