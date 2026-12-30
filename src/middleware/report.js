// Receipt reporter used by the demo merchant server: after a paid request succeeds, post a receipt to OrbitScope.
// Reporting never breaks the paid request: failures are logged, not thrown.
const ID_SAFE = (s) => String(s).replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 128);

/**
 * @param {{ apiUrl: string, merchant: string, asset: {chain:string,network:string,assetId:string},
 *           origin?: 'live'|'synthetic', token?: string, fetchImpl?: typeof fetch, log?: (m:string)=>void }} opts
 */
export function createReporter({ apiUrl, merchant, asset, origin = 'live', token, fetchImpl = fetch, log = console.warn }) {
  return async function report({ protocol, amount, reference, resource, payer, receiptId }) {
    const body = {
      // Deterministic id, so a retry can never create a second row for the same payment. It is NOT idempotent:
      // reportedAt below comes from the clock, so a retry has a different body and the API answers 409 (conflict),
      // keeping the first receipt unchanged; the reporter logs that as a rejection (test/report-retry.test.js).
      receiptId: ID_SAFE(receiptId ?? `${protocol}:${reference}`),
      protocol, merchant, asset, amount: String(amount), reference, resource,
      reportedAt: new Date().toISOString(), origin,
      ...(payer ? { payer } : {}),
    };
    try {
      const res = await fetchImpl(`${apiUrl}/api/receipts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) log(`receipt ${body.receiptId} rejected: HTTP ${res.status} ${JSON.stringify(json)}`);
      return { ok: res.ok, status: res.status, body: json, receiptId: body.receiptId };
    } catch (e) {
      log(`receipt ${body.receiptId} not reported: ${e.message}`);
      return { ok: false, status: 0, error: e.message, receiptId: body.receiptId };
    }
  };
}

/** Express-style wrapper: run `reportArgs(req, res)` after a 2xx response and report it. */
export function reportOnSuccess(report, reportArgs) {
  return (req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const args = reportArgs(req, res);
        if (args) report(args);
      }
    });
    next();
  };
}
