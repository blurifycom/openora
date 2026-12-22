export type Head = { seq: string; hash: string };

export type Epoch = { version: number; fromSeq: string };

export type CopyReport = { copied: number; applied: boolean };

export type LegacyState = { present: boolean; fenced: boolean };

export type Digest = { last: string | null; count: string; digest: string };

export type CopyHooks = {
  afterCopy?: () => Promise<void>;
  duringDrain?: () => Promise<void>;
  afterFenceLift?: () => Promise<void>;
  afterDrain?: () => Promise<void>;
  beforeRetireLock?: () => Promise<void>;
  beforeRetire?: () => Promise<void>;
  beforeSeal?: () => Promise<void>;
};
