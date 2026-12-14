// Name normalisation and similarity used to match employee names between
// the billing excel and the bank statement. Vendors spell names differently
// (initials, swapped order, missing middle names, small typos), so we score
// several views of the same name and keep the best one.

const TITLES = new Set(['MR', 'MRS', 'MS', 'MISS', 'SHRI', 'SRI', 'SMT', 'SH', 'KUM', 'KUMARI', 'DR', 'MD']);

export function normName(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z ]+/g, ' ')
    .split(' ')
    .filter((t) => t && !TITLES.has(t))
    .join(' ');
}

export function initialsOf(name) {
  return normName(name)
    .split(' ')
    .filter(Boolean)
    .map((t) => t[0])
    .join('');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function ratio(a, b) {
  const longest = Math.max(a.length, b.length);
  return longest ? 1 - levenshtein(a, b) / longest : 1;
}

// Token-level comparison: "R KUMAR" vs "RAJESH KUMAR" scores well because the
// initial lines up with the full first name.
function tokenScore(xs, ys) {
  const [small, big] = xs.length <= ys.length ? [xs, ys] : [ys, xs];
  const used = new Set();
  let matched = 0;
  for (const t of small) {
    let best = 0;
    let bestIdx = -1;
    big.forEach((u, i) => {
      if (used.has(i)) return;
      let s = 0;
      if (t === u) s = 1;
      else if (t.length === 1 && u[0] === t) s = 0.8;
      else if (u.length === 1 && t[0] === u) s = 0.8;
      else {
        const r = ratio(t, u);
        s = r >= 0.8 ? r * 0.95 : 0;
      }
      if (s > best) {
        best = s;
        bestIdx = i;
      }
    });
    if (bestIdx >= 0) {
      used.add(bestIdx);
      matched += best;
    }
  }
  return matched / big.length;
}

// Returns a similarity score between 0 and 1 for two raw names.
export function nameSimilarity(a, b) {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const xs = x.split(' ');
  const ys = y.split(' ');
  const sorted = (arr) => [...arr].sort().join(' ');
  return Math.max(
    ratio(x, y),
    ratio(sorted(xs), sorted(ys)),
    ratio(x.replace(/ /g, ''), y.replace(/ /g, '')),
    tokenScore(xs, ys),
  );
}
