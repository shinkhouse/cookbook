import { Coverage } from '../pantry';
import { Recipe } from './recipes.model';

/**
 * The library's question, as `GET /library` takes it (the API's
 * docs/library-api.md). The store builds it from its filter signals; the API
 * answers it over the whole collection, which the app no longer loads.
 */
export interface LibraryFilters {
  /** Search text: a case-blind substring of the title, a tag or an ingredient name. */
  q: string;
  /** Have mode's list of ingredients; results rank by coverage. Never with `q`. */
  have: string;
  /** One facet's choices per group: OR within a group, AND across groups. */
  tagGroups: string[][];
  /** OR'd cookbook ids; NO_COOKBOOK ('') is "filed in no cookbook". */
  cookbooks: string[];
  /** OR'd Needs-work gaps: 'method', 'steps', 'photo'. */
  gaps: string[];
  favorites: boolean;
}

export type LibrarySort = 'default' | 'stale';

export interface LibraryQuery extends LibraryFilters {
  sort: LibrarySort;
  /** From 1. */
  page: number;
  pageSize: number;
}

/** One page of the answer. `page` is the page served, which is the last one when asked past the end. */
export interface LibraryPage {
  items: Recipe[];
  total: number;
  page: number;
  pageSize: number;
  /** Have mode only: each shown recipe's coverage, by slug. */
  coverage?: Readonly<Record<string, Coverage>>;
}

/**
 * What the filter menus need, over recipes not archived. `tags`, `tagCounts`
 * and `gaps` are for the shelf being browsed; the rest are for the whole
 * collection whatever the shelf.
 */
export interface LibrarySummary {
  total: number;
  /** Every tag in use on the shelf, lowercase and sorted; the facets are built from these. */
  tags: string[];
  /** How many of the shelf's recipes carry each tag. */
  tagCounts: Readonly<Record<string, number>>;
  /** How many of the shelf's recipes carry each Needs-work gap. */
  gaps: Readonly<Record<string, number>>;
  /** Filed in no cookbook that still exists. */
  unfiled: number;
  favorites: number;
  /** How many recipes are filed in each cookbook id. */
  cookbooks: Readonly<Record<string, number>>;
}

/** A recipe a new one would repeat: from the same page, or else with the same title. */
export interface RecipeRepeat {
  recipe: Recipe;
  samePage: boolean;
}
