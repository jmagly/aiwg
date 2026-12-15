/**
 * Read every item from a page-numbered tracker list.
 *
 * Servers cap the page size below what a client asks for (Gitea returns at most
 * 50 by default), so a short page does not mean the last page. Some lists, such
 * as Gitea issue comments, ignore the page number and repeat the full list.
 * Reading therefore ends at the first page that adds no unseen item.
 */
export async function* trackerPages<T>(
  read: (page: number) => Promise<T[]>, key: (item: T) => string | number,
): AsyncGenerator<T[]> {
  const seen = new Set<string | number>();
  for (let page = 1; ; page++) {
    const fresh = (await read(page)).filter(item => !seen.has(key(item)));
    if (!fresh.length) return;
    for (const item of fresh) seen.add(key(item));
    yield fresh;
  }
}
