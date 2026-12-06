import { describe, expect, it } from 'vitest';
import { isLoopback, isPrivateAddress } from '../src/lib/network.js';

describe('LAN-only address filter', () => {
  it.each([
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '10.0.0.7',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.100',
    '::ffff:192.168.1.23',
    '169.254.10.20',
    'fd12:3456::1',
    'fe80::1c2b:3cff:fe4d:5e6f',
  ])('accepts local address %s', (a) => expect(isPrivateAddress(a)).toBe(true));

  it.each([
    '8.8.8.8',
    '::ffff:8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '192.169.1.1',
    '100.64.0.1', // carrier-grade NAT is shared with other ISP customers
    '2001:4860:4860::8888',
    '',
    undefined,
    'not-an-ip',
    '192.168.1',
    '192.168.1.300',
  ])('rejects %s', (a) => expect(isPrivateAddress(a)).toBe(false));

  it('detects loopback only', () => {
    expect(isLoopback('127.0.0.1')).toBe(true);
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopback('::1')).toBe(true);
    expect(isLoopback('192.168.1.5')).toBe(false);
    expect(isLoopback(undefined)).toBe(false);
  });
});
