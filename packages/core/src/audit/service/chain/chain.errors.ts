import { HASH_VERSION } from '../../schema/index.js';

export class HashVersionError extends Error {
  constructor(version: number) {
    super(
      `audit_hash_epoch names hash version ${version}, this build hashes with version ${HASH_VERSION}: deploy the build that knows it`,
    );
  }
}

export class HashVersionPendingError extends Error {
  constructor(version: number) {
    super(
      `audit_hash_epoch ends at hash version ${version}, this build hashes with version ${HASH_VERSION}: run the audit migrate before this build appends`,
    );
  }
}
