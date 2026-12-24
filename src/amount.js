// Amount formatting for display. Amounts are integer base units (BigInt or a decimal-digit string).
// Floating point is never used: the conversion is done on the digit string.

const DIGITS = /^[0-9]+$/;
const MAX_DECIMALS = 38; // i128 has at most 39 digits; more decimals than that is never valid for a token

/**
 * Parse an amount in base units into a non-negative BigInt.
 * Accepts a BigInt or a string of decimal digits. Rejects numbers (floats are never allowed for money),
 * negative values, signs, whitespace, decimal points, exponents and empty input.
 *
 * @param {bigint | string} baseUnits
 * @returns {bigint}
 */
export function parseBaseUnits(baseUnits) {
  if (typeof baseUnits === 'bigint') {
    if (baseUnits < 0n) throw new RangeError(`amount must not be negative: ${baseUnits}`);
    return baseUnits;
  }
  if (typeof baseUnits === 'string') {
    if (!DIGITS.test(baseUnits)) throw new TypeError(`amount must be a string of decimal digits (base units): ${JSON.stringify(baseUnits)}`);
    return BigInt(baseUnits);
  }
  throw new TypeError(`amount must be a BigInt or a decimal-digit string, got ${typeof baseUnits}; never pass a JS number for money`);
}

/**
 * Format an amount in integer base units as a decimal string, optionally followed by the asset symbol.
 *
 * By default every decimal place is shown, so no base unit is hidden: formatAmount(10000000n, 7, { symbol: 'XLM' })
 * returns "1.0000000 XLM". With { trim: true } trailing zeros are removed down to minFractionDigits
 * (default 2): "1.00 XLM". Trimming never rounds, so non-zero digits are always shown.
 *
 * @param {bigint | string} baseUnits non-negative integer amount in the asset's smallest unit
 * @param {number} decimals the asset's decimal places (7 for XLM and USDC on Stellar)
 * @param {{ symbol?: string, trim?: boolean, minFractionDigits?: number }} [options]
 * @returns {string}
 */
export function formatAmount(baseUnits, decimals, options = {}) {
  const value = parseBaseUnits(baseUnits);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new RangeError(`decimals must be an integer from 0 to ${MAX_DECIMALS}, got ${decimals}`);
  }
  const { symbol, trim = false, minFractionDigits = 2 } = options;
  if (!Number.isInteger(minFractionDigits) || minFractionDigits < 0) {
    throw new RangeError(`minFractionDigits must be a non-negative integer, got ${minFractionDigits}`);
  }
  if (symbol !== undefined && (typeof symbol !== 'string' || symbol.trim() === '')) {
    throw new TypeError('symbol must be a non-empty string when given');
  }

  const digits = value.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  let fraction = digits.slice(digits.length - decimals);

  if (trim) {
    const keep = Math.min(minFractionDigits, decimals);
    let end = fraction.length;
    while (end > keep && fraction[end - 1] === '0') end--;
    fraction = fraction.slice(0, end);
  }

  const number = fraction.length > 0 ? `${whole}.${fraction}` : whole;
  return symbol ? `${number} ${symbol}` : number;
}
