/** Small number formatters shared by Explore and the stages. */

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString();
}

export function fmtNum(n: number, decimals = 2): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

export function pct(n: number, decimals = 0): string {
  return (n * 100).toFixed(decimals) + "%";
}
