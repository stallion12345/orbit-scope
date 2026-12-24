// XLM decimal string <-> integer stroops, without floating point.
const XLM = /^([0-9]+)(?:\.([0-9]{1,7}))?$/;

/** "1.5" -> 15000000n. Rejects negatives, more than 7 decimals, exponents and non-strings. */
export function xlmToStroops(s) {
  const m = typeof s === 'string' ? s.trim().match(XLM) : null;
  if (!m) throw new RangeError(`not an XLM amount with at most 7 decimals: ${JSON.stringify(s)}`);
  return BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0'));
}
