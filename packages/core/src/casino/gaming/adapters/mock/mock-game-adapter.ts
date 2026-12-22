import type { GameAdapter } from '@openora/core/contracts';

async function launchGame(gameId: string, userId: string, currency: string) {
  const token = `mock-token-${gameId}-${userId}-${Date.now()}`;
  const launchUrl = `https://mock-provider.example.com/play?gameId=${gameId}&currency=${currency}&token=${token}`;
  return { launchUrl, token };
}

async function endRound(_externalRoundId: string) {}

export function createMockGameAdapter() {
  return {
    launchGame,
    endRound,
  } satisfies GameAdapter;
}

export type MockGameAdapter = ReturnType<typeof createMockGameAdapter>;
