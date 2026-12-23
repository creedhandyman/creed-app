/**
 * Reads that can outgrow a Supabase limit. One home for both rules:
 *  - One read returns at most 1,000 rows and never says it stopped, whatever
 *    `.limit()` asks for. Anything that grows with the business goes through
 *    `readAll`.
 *  - An `.in()` list travels in the request address, which is refused over
 *    about 25 KB (~640 ids). A list that can grow goes through `readByIds`.
 *    (A whole record used as a match has the same problem: lib/blob-guard.ts.)
 * Both return `{ data, error }` like a normal read. On an error `data` is
 * empty: half a list never passes for the whole one.
 */
export const PAGE_ROWS = 1000;
const ID_CHUNK = 150;

type Err = { message: string };
export type Read<T> = PromiseLike<{ data: T[] | null; error: Err | null }>;
type Result<T> = { data: T[]; error: Err | null };

export const chunks = <T,>(a: T[], n = ID_CHUNK): T[][] =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Every row, a page at a time. `page` must sort by something unique (end with
 *  `.order("id")`), or rows can repeat or go missing between pages. */
export async function readAll<T>(page: (from: number, to: number) => Read<T>): Promise<Result<T>> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1);
    if (error) return { data: [], error };
    out.push(...(data || []));
    if (!data || data.length < PAGE_ROWS) return { data: out, error: null };
  }
}

/** Rows for a list of ids, asked for in groups. */
export async function readByIds<T>(ids: string[], read: (part: string[]) => Read<T>): Promise<Result<T>> {
  const out: T[] = [];
  for (const part of chunks(ids)) {
    const { data, error } = await read(part);
    if (error) return { data: [], error };
    out.push(...(data || []));
  }
  return { data: out, error: null };
}
