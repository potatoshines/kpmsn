// Usage counters per resource: times suggested (once per call) and times dismissed.
//
// DEMO ONLY. The starting numbers are made up and live in the catalog CSV (times_suggested,
// times_dismissed). What happens in this browser tab is added on top and kept for the session
// (sessionStorage), so the numbers grow while someone tries the site and go back to the made-up
// values in a new session. Shared, real counts need a server; nothing here leaves the browser.
const KEY = "kp_usage_session";

export function createStats({ store = globalThis.sessionStorage } = {}) {
  let added = {};
  try {
    added = JSON.parse(store?.getItem(KEY) || "{}") || {};
  } catch {
    added = {}; // storage blocked or unreadable: count in memory for this page only
  }
  const save = () => {
    try {
      store?.setItem(KEY, JSON.stringify(added));
    } catch {
      /* private mode or blocked storage: the in-memory count still works */
    }
  };
  return {
    // row: the catalog row, whose `uses` holds the made-up starting numbers.
    get(row) {
      const a = added[row.id] || {};
      return {
        suggested: (row.uses?.suggested || 0) + (a.suggested || 0),
        dismissed: (row.uses?.dismissed || 0) + (a.dismissed || 0),
      };
    },
    hit(id, kind) {
      const a = (added[id] ||= {});
      a[kind] = (a[kind] || 0) + 1;
      save();
    },
  };
}
