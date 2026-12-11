/** Sort key: tier, then newer firstSeenAt, then higher fit, then oid. */
export function compareScored(
  a: { tier: number; firstSeenAt: number; fit?: number; oid: string },
  b: { tier: number; firstSeenAt: number; fit?: number; oid: string },
): number {
  return a.tier - b.tier || b.firstSeenAt - a.firstSeenAt || (b.fit ?? 0) - (a.fit ?? 0) || (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0);
}
