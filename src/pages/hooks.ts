import { useCallback, useEffect, useRef, useState } from "react";
import { continuation, type Cont, type Page, type Section } from "../api/yt";

/** Loads a page and supports infinite continuation of the page itself or its last shelf. */
export function usePage(loader: () => Promise<Page>, deps: unknown[]) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const nextRef = useRef<{ cont: Cont; target: "page" | number } | null>(null);
  const gen = useRef(0);

  const computeNext = (p: Page) => {
    if (p.cont) return { cont: p.cont, target: "page" as const };
    for (let i = p.sections.length - 1; i >= 0; i--) if (p.sections[i].cont) return { cont: p.sections[i].cont!, target: i };
    return null;
  };

  const reload = useCallback(() => {
    const g = ++gen.current;
    setPage(null); setError(null);
    loader().then((p) => { if (g !== gen.current) return; setPage(p); nextRef.current = computeNext(p); })
      .catch((e) => g === gen.current && setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => { reload(); }, [reload]);

  const loadMore = useCallback(async () => {
    const n = nextRef.current;
    if (!n || loadingMore) return;
    const g = gen.current;
    setLoadingMore(true);
    nextRef.current = null;
    try {
      const r = await continuation(n.cont);
      if (g !== gen.current) return;
      setPage((p) => {
        if (!p) return p;
        let sections: Section[];
        let cont = p.cont;
        if (n.target === "page") {
          sections = [...p.sections, ...r.sections];
          cont = r.next;
          if (r.items.length) sections.push({ layout: "list", items: r.items });
          nextRef.current = r.next ? { cont: r.next, target: "page" } : null;
        } else {
          const idx = n.target;
          sections = p.sections.slice();
          const s = sections[idx];
          const items = [...s.items, ...r.items, ...r.sections.flatMap((x) => x.items)];
          sections[idx] = { ...s, items, cont: r.next };
          nextRef.current = r.next ? { cont: r.next, target: idx } : null;
        }
        return { ...p, sections, cont };
      });
    } catch (e) {
      console.warn("continuation failed", e);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore]);

  return { page, error, reload, loadMore, loadingMore, hasMore: () => nextRef.current != null, setPage };
}

/** Calls `onHit` when the sentinel scrolls near the viewport. */
export function useInfinite(onHit: () => void, enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled || !ref.current) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && onHit(), { rootMargin: "800px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [onHit, enabled]);
  return ref;
}
