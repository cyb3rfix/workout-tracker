import os from 'node:os';

/** "::ffff:192.168.1.5" → "192.168.1.5" (IPv4 clients on a dual-stack socket). */
function unmap(address: string): string {
  return address.toLowerCase().startsWith('::ffff:') && address.includes('.') ? address.slice(7) : address;
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return octets.every((o) => o >= 0 && o <= 255) ? octets : null;
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = unmap(address);
  if (a === '::1') return true;
  const o = ipv4Octets(a);
  return !!o && o[0] === 127;
}

/**
 * True for addresses that can only originate inside the local network:
 * loopback, RFC 1918 private ranges, IPv4 link-local, and IPv6 loopback / unique-local / link-local.
 * Public addresses, and carrier-grade NAT (100.64.0.0/10) which is shared with other ISP customers, are rejected.
 */
export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  const a = unmap(address).toLowerCase();
  const o = ipv4Octets(a);
  if (o) {
    const [x, y] = o;
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  if (a === '::1') return true;
  const first = a.split(':')[0];
  if (!/^[0-9a-f]{1,4}$/.test(first)) return false;
  const head = parseInt(first, 16);
  return (head & 0xfe00) === 0xfc00 /* fc00::/7 */ || (head & 0xffc0) === 0xfe80; /* fe80::/10 */
}

const VIRTUAL_ADAPTER = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|vbox|loopback|tailscale|zerotier|hamachi|npcap|bluetooth/i;

export interface LanAddress {
  address: string;
  interface: string;
  /** Probably a VM / container / VPN adapter rather than the real Wi-Fi or Ethernet card. */
  virtual: boolean;
}

/** Private IPv4 addresses of this machine, real adapters first. */
export function lanAddresses(): LanAddress[] {
  const found: LanAddress[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal || !isPrivateAddress(info.address) || info.address.startsWith('169.254.')) continue;
      found.push({ address: info.address, interface: name, virtual: VIRTUAL_ADAPTER.test(name) });
    }
  }
  const rank = (a: LanAddress) => (a.virtual ? 2 : a.address.startsWith('192.168.') ? 0 : 1);
  return found.sort((a, b) => rank(a) - rank(b));
}
