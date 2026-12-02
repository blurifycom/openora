import { describe, expect, it } from 'vitest';
import { boundedLabel } from '../labels.js';

describe('boundedLabel', () => {
  it.each([
    'psp',
    'create_deposit',
    'gaming.category.sweep',
    'http2',
    'oauth2',
    'trc20',
    'erc20',
    'sha256',
  ])('keeps the bounded name %s', (value) => {
    expect(boundedLabel(value)).toBe(value);
  });

  it.each([
    ['an amount', '250'],
    ['a decimal amount', '12.5'],
    ['a comma decimal', '0,75'],
    ['a uuid', '4f1c2a9e-8b7d-4e21-9c3f-0a1b2c3d4e5f'],
    ['a hex address', '0x52908400098527886e0f7030069857d2e4169ee7'],
    ['a long base58 address', 'tq5ngxk9hjrvjc7wvj2kq6nm8ckz4xvf3u'],
    ['a player id', 'player-102938'],
    ['free text', 'deposit failed for user'],
    ['a two digit amount', '50'],
    ['an exponent amount', '1e3'],
    ['a numbered player', 'player_42'],
    ['a nanoid', 'v1stgxr8_z5jdhi6b-myt'],
    ['a cuid', 'tz4a98xxat96iws9zmbrgj3a'],
    ['a lowercased base58 address', 'rpemhgqduhwbfqqokwpbqxjyhqmgcxrw'],
    ['digits split by a separator', 'ab3_cd4'],
    ['a short mixed id', 'usr-k2_m9'],
  ])('sends %s to other', (_, value) => {
    expect(boundedLabel(value)).toBe('other');
  });
});
