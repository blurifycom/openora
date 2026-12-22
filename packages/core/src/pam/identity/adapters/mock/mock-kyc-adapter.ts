import type {
  KycAdapter,
  KycDocument,
  KycResult,
  KycTier,
  KycVendorStatus,
} from '@openora/core/contracts';

type MockKycAdapterDeps = {
  autoApproves: true;
};

async function submit(userId: string, _docs: KycDocument[], tier: KycTier): Promise<KycResult> {
  return { referenceId: `mock-${userId}-${tier}`, status: 'approved' };
}

async function getStatus(_userId: string, _tier: KycTier): Promise<KycVendorStatus> {
  return 'approved';
}

export function createMockKycAdapter() {
  const deps: MockKycAdapterDeps = { autoApproves: true };
  return {
    autoApproves: deps.autoApproves,
    submit,
    getStatus,
  } satisfies KycAdapter;
}

export type MockKycAdapter = ReturnType<typeof createMockKycAdapter>;
