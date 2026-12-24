/** The one way money is SHOWN: "$8,622.50". Always the thousands comma, always
 *  two decimals, minus sign in front of the dollar sign ("-$40.00").
 *  Display only: never feed the result back into math, a saved field or a
 *  charge. Rounds to the cent the same way the checkout does. */
export function usd(n: number | null | undefined): string {
  const cents = Math.round((Number(n) || 0) * 100);
  if (!Number.isFinite(cents) || cents === 0) return "$0.00";
  const text = (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? "-" : ""}$${text}`;
}

/** Same, from whole cents. */
export const usdCents = (cents: number | null | undefined): string => usd((Number(cents) || 0) / 100);
