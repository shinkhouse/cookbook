import { LibraryFilters, LibraryPage, LibraryQuery, LibrarySummary, RecipeRepeat } from '../model/library.model';
import { Recipe } from '../model/recipes.model';
import { Coverage, compareCoverage, coverageOf, parseHave } from '../pantry';
import { gapKeys } from '../recipe-health';

/**
 * The library's answers computed in memory: what RecipeStore did over the
 * whole collection before the API took it over (cookbook 1465ea9), kept for
 * the fake repository. The API's library.repository.js was checked against
 * exactly this code over all 75,691 recipes, so the fake answers as the API
 * does.
 *
 * `recipes` are the ones not archived, in library order; `known` the ids of
 * the cookbooks that exist.
 */

/** "Not cooked lately": cooked but undated, then oldest `lastCooked`, then never cooked. */
export function compareStale(a: Recipe, b: Recipe): number {
  const rank = (r: Recipe) => (r.lastCooked ? 1 : r.cooked > 0 ? 0 : 2);
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (a.lastCooked && b.lastCooked && a.lastCooked !== b.lastCooked) {
    return a.lastCooked < b.lastCooked ? -1 : 1;
  }
  return a.title.localeCompare(b.title);
}

const isUnfiled = (recipe: Recipe, known: ReadonlySet<string>) => !recipe.cookbooks.some((id) => known.has(id));

function filtered(recipes: readonly Recipe[], known: ReadonlySet<string>, filters: LibraryFilters): Recipe[] {
  const gaps = new Set(filters.gaps);
  const cookbooks = new Set(filters.cookbooks);
  return recipes.filter((r) => {
    const tags = new Set(r.tags.map((t) => t.toLowerCase()));
    if (!filters.tagGroups.every((group) => group.some((t) => tags.has(t.toLowerCase())))) return false;
    if (filters.favorites && r.favorite !== true) return false;
    if (gaps.size > 0 && !gapKeys(r).some((k) => gaps.has(k))) return false;
    const filed = isUnfiled(r, known) ? cookbooks.has('') : r.cookbooks.some((id) => cookbooks.has(id));
    if (cookbooks.size > 0 && !filed) return false;
    return true;
  });
}

/** Every result in order, with coverage when a have list ranks them. */
function results(
  recipes: readonly Recipe[],
  known: ReadonlySet<string>,
  filters: LibraryFilters,
  sort: LibraryQuery['sort'] = 'default',
): { list: Recipe[]; coverage: Map<string, Coverage> | null } {
  const pool = filtered(recipes, known, filters);
  const have = filters.have ? parseHave(filters.have) : [];
  if (have.length > 0) {
    const bySlug = new Map(recipes.map((r) => [r.slug, r]));
    const ranked: { recipe: Recipe; title: string; coverage: Coverage }[] = [];
    for (const recipe of pool) {
      if (recipe.component) continue;
      const parts = (recipe.components ?? []).map((c) => bySlug.get(c.slug)).filter((r): r is Recipe => !!r);
      const coverage = coverageOf([...recipe.ingredients, ...parts.flatMap((p) => p.ingredients)], have);
      if (coverage && coverage.covered > 0) ranked.push({ recipe, title: recipe.title, coverage });
    }
    ranked.sort(compareCoverage);
    return { list: ranked.map((r) => r.recipe), coverage: new Map(ranked.map((r) => [r.recipe.slug, r.coverage])) };
  }
  // A have list that parses to nothing is searched as text, as the box did.
  const needle = (filters.have || filters.q).trim().toLowerCase();
  const list = !needle
    ? pool
    : pool.filter(
        (r) =>
          r.title.toLowerCase().includes(needle) ||
          r.tags.some((t) => t.toLowerCase().includes(needle)) ||
          r.ingredients.some((i) => i.name.toLowerCase().includes(needle)),
      );
  return { list: sort === 'stale' ? [...list].sort(compareStale) : list, coverage: null };
}

export function answerQuery(recipes: readonly Recipe[], known: ReadonlySet<string>, query: LibraryQuery): LibraryPage {
  const { list, coverage } = results(recipes, known, query, query.sort);
  const pageCount = Math.max(1, Math.ceil(list.length / query.pageSize));
  const page = Math.min(Math.max(1, query.page), pageCount);
  const items = list.slice((page - 1) * query.pageSize, page * query.pageSize);
  const answer: LibraryPage = { items, total: list.length, page, pageSize: query.pageSize };
  if (coverage) answer.coverage = Object.fromEntries(items.map((r) => [r.slug, coverage.get(r.slug)!]));
  return answer;
}

/** Tags, their counts and gaps for the shelf (`cookbooks`; none is everything); the rest for the whole collection. */
export function summarize(
  recipes: readonly Recipe[],
  known: ReadonlySet<string>,
  cookbooks: readonly string[] = [],
): LibrarySummary {
  const shelf = filtered(recipes, known, { q: '', have: '', tagGroups: [], cookbooks: [...cookbooks], gaps: [], favorites: false });
  const gaps: Record<string, number> = { method: 0, steps: 0, photo: 0 };
  const tagCounts: Record<string, number> = {};
  for (const r of shelf) {
    for (const key of gapKeys(r)) gaps[key] = (gaps[key] ?? 0) + 1;
    for (const tag of new Set(r.tags.map((t) => t.toLowerCase()))) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
  }
  const filed: Record<string, number> = {};
  for (const r of recipes) for (const id of r.cookbooks) filed[id] = (filed[id] ?? 0) + 1;
  return {
    total: recipes.length,
    tags: Object.keys(tagCounts).sort(),
    tagCounts,
    gaps,
    unfiled: recipes.filter((r) => isUnfiled(r, known)).length,
    favorites: recipes.filter((r) => r.favorite === true).length,
    cookbooks: filed,
  };
}

export function pickSurprise(
  recipes: readonly Recipe[],
  known: ReadonlySet<string>,
  filters: LibraryFilters,
  rand: () => number,
): Recipe | null {
  const pool = results(recipes, known, filters).list.filter((r) => !r.component);
  return pool.length > 0 ? pool[Math.floor(rand() * pool.length)] : null;
}

/** A page address reduced to what identifies the page: no scheme, `www.`, query, fragment or trailing slash. */
export function pageKey(url: string | undefined): string {
  if (!url) return '';
  try {
    const { host, pathname } = new URL(url);
    return `${host.replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return '';
  }
}

export function findRepeat(recipes: readonly Recipe[], title: string, sourceUrl: string): RecipeRepeat | null {
  const page = pageKey(sourceUrl);
  const bySource = page ? recipes.find((r) => pageKey(r.sourceUrl) === page) : undefined;
  if (bySource) return { recipe: bySource, samePage: true };
  const wanted = title.trim().toLowerCase();
  const byTitle = wanted ? recipes.find((r) => r.title.trim().toLowerCase() === wanted) : undefined;
  return byTitle ? { recipe: byTitle, samePage: false } : null;
}
