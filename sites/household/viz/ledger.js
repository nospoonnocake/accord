// Network ledger: every request this page makes, logged when it is sent, and set beside
// what the browser itself recorded (resource timing, CSP violations), so a request that
// went round the page's own wrapper would show up as a difference.
//
// It is evidence about this page in this session, not a proof about all possible code.
// The ceiling is never stored here: snapshot() is handed it and only counts matches.

/**
 * :param host: the one origin this page is allowed to contact (the relay).
 * :return: { sent(method, url, body), snapshot(ceilingMinor, publicValues) }.
 */
export function createLedger(host) {
  const requests = [];
  const blocked = [];
  let seen = 0;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (entry.name.startsWith(host)) seen++;
    }).observe({type: 'resource', buffered: true});
  } catch { /* Resource timing unavailable: the ledger still lists what the page sent. */ }
  document.addEventListener('securitypolicyviolation', (event) => blocked.push(event.blockedURI || event.violatedDirective));
  const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
  const door = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('connect-src')) || '';

  /** Count parsed JSON values in a body that equal any of the wanted values. */
  function matches(body, wanted) {
    if (!body) return 0;
    let count = 0;
    const walk = (value) => {
      if (value && typeof value === 'object') return Object.values(value).forEach(walk);
      if (wanted.some((w) => value === w || String(value) === String(w))) count++;
    };
    try { walk(JSON.parse(body)); } catch { /* Not JSON: nothing to compare value by value. */ }
    return count;
  }

  return {
    /** Log a request at the moment it is sent. Returns the entry so the caller can mark how it ended. */
    sent(method, url, body) {
      const entry = {method, path: url.replace(host, ''), body: body || null, bytes: body ? new TextEncoder().encode(body).length : 0, state: 'pending'};
      requests.push(entry);
      return entry;
    },
    /**
     * :param ceilingMinor: the private ceiling in pence, or NaN.
     * :param publicValues: values the visitor has chosen to publish (tier prices), in pence.
     */
    snapshot(ceilingMinor, publicValues = []) {
      const wanted = Number.isFinite(ceilingMinor) ? [ceilingMinor, ceilingMinor / 100] : [];
      const hits = wanted.length ? requests.reduce((n, r) => n + matches(r.body, wanted), 0) : 0;
      const finished = requests.filter((r) => r.state !== 'pending').length;
      return {
        requests, door, hits, seen, finished,
        pending: requests.length - finished,
        blocked: blocked.length,
        // A ceiling set exactly on a tier price will match that published price.
        isPublic: hits > 0 && publicValues.includes(ceilingMinor),
        // More seen by the browser than logged here would mean a request bypassed the wrapper.
        bypass: seen > requests.length,
      };
    },
  };
}
