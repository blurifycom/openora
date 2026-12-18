import { describe, expect, it } from 'vitest';
import { automaticMcpRevokeReason } from '../admin-user-directory.js';

describe('automaticMcpRevokeReason', () => {
  it.each([
    [{ isActive: false }, 'admin_disabled'],
    [{ isActive: false, role: 'admin' }, 'admin_disabled'],
    [{ isActive: false, role: 'support' }, 'admin_disabled'],
    [{ role: 'support' }, 'admin_role_removed'],
    [{ role: 'player' }, 'admin_role_removed'],
    [{ role: '' }, 'admin_role_removed'],
    [{ role: 'Admin' }, 'admin_role_removed'],
    [{ isActive: true, role: 'support' }, 'admin_role_removed'],
    [{ role: 'admin' }, null],
    [{ isActive: true }, null],
    [{ isActive: true, role: 'admin' }, null],
    [{}, null],
    [{ isActive: undefined, role: undefined }, null],
  ])('patch %j gives %j', (patch, expected) => {
    expect(automaticMcpRevokeReason(patch)).toBe(expected);
  });
});
