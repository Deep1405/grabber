import ipaddr from 'ipaddr.js';

/** Parse an IPv4/IPv6 literal, returning null when it is not an address. */
export function parseIp(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^\[|\]$/g, '');
  if (!trimmed || !ipaddr.isValid(trimmed)) return null;
  return ipaddr.parse(trimmed);
}

/**
 * True only for globally routable unicast addresses.
 * Loopback, private, link-local, CGNAT, multicast, reserved, unspecified and
 * IPv4-mapped private addresses are all rejected.
 */
export function isPublicAddress(value) {
  const parsed = parseIp(value);
  if (!parsed) return false;
  if (parsed.kind() === 'ipv6') {
    if (parsed.isIPv4MappedAddress()) {
      return isPublicAddress(parsed.toIPv4Address().toString());
    }
    return parsed.range() === 'unicast';
  }
  return parsed.range() === 'unicast';
}

export function isLoopbackAddress(value) {
  const parsed = parseIp(value);
  if (!parsed) return false;
  if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
    return isLoopbackAddress(parsed.toIPv4Address().toString());
  }
  return parsed.range() === 'loopback';
}
