# Server-side library: paging, sorting, filters and search in the API

2026-11-30. Sam: "we should probably also make backend and frontend updates so
that our APIs handle pagination, sorting, filters, etc rather than on the
frontend."

## Why

The app loaded the whole collection with one `GET /recipes` and did everything
else in the browser. That was 3 MB for 2,397 recipes. The Imports 11-30-26
cookbook (73,294 recipes from the recipebook archive) took the collection to
75,691 and the list to about 120 MB; Mongo now refuses to sort it unindexed and
the request answers 500. The library is down until this ships. Recipe pages
still work, since `GET /recipes/:slug` reads one document.

## What moves to the server

Everything the library derives from the whole collection:

| Client today (RecipeStore) | Server |
|---|---|
| `results` / `pageResults` / `pageCount` | `GET /library` |
| search text over title, tags, ingredient names | `GET /library?q=` |
| have mode (`coverageOf`, `compareCoverage`) | `GET /library?have=` |
| facet selection (`matchesSelection`) | `GET /library?tag=a\|b&tag=c` |
| cookbook shelf incl. "Not in a cookbook" | `GET /library?cookbook=id` (`cookbook=` = unfiled) |
| favorites only | `GET /library?favorites=true` |
| Needs-work gaps | `GET /library?gap=method&gap=photo` |
| "Not cooked lately" sort (`compareStale`) | `GET /library?sort=stale` |
| `tags` → facets, `gapCounts`, unfiled count, `favCount`, `countIn` | `GET /library/summary` |
| `surprise()` | `GET /library/surprise?…filters` |
| create form's duplicate warning | `GET /library/lookup?title=&sourceUrl=` |
| `uniqueSlug` | `POST /recipes?suffix=true` picks the free slug |
| list, favorites, book: recipes by slug / by cookbook | `GET /recipes?slug=a&slug=b`, `GET /recipes?cookbook=id` |
| photo proxy allowlist (`list()`) | `repository.hasPhoto(src)` |

The rules are the ones the client used, moved rather than redesigned:

- A selection is grouped by facet on the client (it owns the facet
  vocabulary). Each `tag` value is one facet's choices, `|`-separated: OR within
  a value, AND across values.
- Cookbooks are OR'd. `cookbook=` (empty) stands for NO_COOKBOOK: filed in no
  cookbook that still exists, read from the cookbooks collection.
- Gaps are OR'd: `method` no steps, `steps` 1–2 steps with 8+ ingredients,
  `photo` no photo. Computed in the query, not stored, as recipe-health.ts says.
- `q` is a case-blind substring of the title, a tag or an ingredient name.
- `have` is parsed with parseHave and ranked by coverageOf/compareCoverage,
  ported to the API with ingredientKey and containsWord. Components are left
  out and a parent counts its components' ingredients, as before. Mongo first
  narrows to recipes with an ingredient name containing a word of the list
  (a superset: a covered recipe always shares a word); the exact coverage is
  then computed in Node over just those.
- Default order is `order`; `stale` is rank (cooked undated, dated oldest
  first, never cooked) then title, and is ignored in have mode.
- Pages are 48 (`PAGE_SIZE`), 1-based. A page past the end answers the last
  page and says which it is, so the client never clamps.
- Archived recipes never appear in any of these.

## Contract

`GET /library` → `{ items: Recipe[], total, page, pageSize, coverage? }`,
`coverage` = `{ [slug]: { covered, total, ratio } }` in have mode only.

`GET /library/summary` → `{ total, tags: string[], gaps: { method, steps,
photo }, unfiled, favorites, cookbooks: { [id]: count } }`, every count over
the non-archived collection (not the current filter), as the client's were.

`GET /library/surprise` → one Recipe from the filtered set (components left
out), or 404.

`GET /library/lookup?title=&sourceUrl=` → `{ recipe, samePage }` or `null`:
the same page (host without www, path, no query, case-blind) first, else the
same title (trimmed, case-blind).

`GET /recipes` now needs `slug` (repeatable, up to 200) or `cookbook`; with
neither it is a 400 that names `/library`. The unfiltered list is what took the
API down, and the old site calling it would only do it again.

`POST /recipes?suffix=true`: a taken slug becomes `-2`, `-3`, … server-side,
and the 201 carries the slug used. Without the flag a clash is still 409.

## Indexes

`order`, `tags`, `cookbooks`, `favorite`, `photo`, `components.slug`, made by
`scripts/create-indexes.js --confirm` (one Atlas for local and Heroku). The
library query sorts a small projection and fetches the page's 48 documents by
id, so no sort ever holds whole recipes.

## Client

RecipeStore keeps the filter signals and their behaviour (page resets when the
question changes) but no longer holds the collection:

- `results`/`pageResults`/`pageCount`/`currentPage`/`coverage`/`status` come
  from the current `/library` answer. A newer question wins: a slower older
  answer is dropped.
- `facets`, `gapCounts`, `unfiledCount`, `favCount`, cookbook counts come from
  `/library/summary`, refetched after a write.
- A cache of recipes seen (`bySlug`) fed by pages, `open(slug)` (recipe page,
  cook mode, edit, tab title; loads its components too) and `ensure(slugs)`
  (shopping list, favorites migration). `statusOf(slug)` replaces the global
  status on the pages that show one recipe.
- `RecipeRepository` gains `query`, `summary`, `surprise`, `lookup`,
  `getMany`, `inCookbook`, and `create` suffixes on the server; `list` goes.
  The in-memory test repository implements them with the old client code
  (matchesSelection, coverageOf, compareStale, gapKeys), so it stays the
  reference the API mirrors.
