import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, Provider, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { DEFAULT_COOKBOOK_ID } from './model/cookbooks.model';
import {
  LibraryFilters,
  LibraryPage,
  LibraryQuery,
  LibrarySummary,
  RecipeRepeat,
} from './model/library.model';
import { Recipe } from './model/recipes.model';
import { DeviceStore } from './stores/device.store';

/**
 * Where the recipe collection lives: the MongoDB-backed api.samuelhinkhouse.com.
 *
 * A seam rather than RecipeStore calling HttpClient directly, so the store and
 * every screen above it stay ignorant of transport, and tests can swap in an
 * in-memory fake.
 *
 * Per-record or per-page, never the whole collection, because the API is. The failure
 * contract is the same for every method: a 404 on `update` or `remove` is an
 * ordinary answer ("that recipe is not there") and comes back as null/false;
 * every other failure rejects, so a caller can never mistake an outage or a
 * refused write for success.
 */
export abstract class RecipeRepository {
  /**
   * One page of the library for a question: the collection is far too big to
   * load (75,000 recipes), so the API filters, ranks and pages it.
   */
  abstract query(query: LibraryQuery): Promise<LibraryPage>;

  /** Tags and counts for a shelf (`cookbooks` as the library sends them; none is everything), for the menus. */
  abstract summary(cookbooks: readonly string[]): Promise<LibrarySummary>;

  /** A random recipe from what the filters show, components left out; null when there is none. */
  abstract surprise(filters: LibraryFilters): Promise<Recipe | null>;

  /** A recipe a new one would repeat (same page, else same title), or null. */
  abstract lookup(title: string, sourceUrl: string): Promise<RecipeRepeat | null>;

  /** The recipes with these slugs that exist, in the order given. */
  abstract getMany(slugs: readonly string[]): Promise<Recipe[]>;

  /** Every recipe filed in one cookbook, in library order. Rejects for one too big to send. */
  abstract inCookbook(cookbookId: string): Promise<Recipe[]>;

  /**
   * One recipe as the server has it now, archived included when writable. Null
   * when the slug is unknown (404). Read just before a full write, so the write
   * does not undo what a device saved since this tab loaded.
   */
  abstract get(slug: string): Promise<Recipe | null>;

  /**
   * Adds a recipe and resolves to what the API stored. A taken slug is stored
   * under the first free slug-2, slug-3, …; the answer carries the one used.
   */
  abstract create(recipe: Recipe): Promise<Recipe>;

  /** Replaces a recipe, matched on slug. Null when the slug is unknown (404). */
  abstract update(recipe: Recipe): Promise<Recipe | null>;

  /** Deletes a recipe. False when the slug is unknown (404). */
  abstract remove(slug: string): Promise<boolean>;

  /**
   * Appends a note and resolves to the updated recipe. Null when the slug is
   * unknown (404). One of the narrow writes an unlocked device makes.
   */
  abstract addNote(slug: string, note: string): Promise<Recipe | null>;

  /**
   * Counts one more time cooked and resolves to the updated recipe; the server
   * stamps `lastCooked`. Null when the slug is unknown (404).
   */
  abstract markCooked(slug: string): Promise<Recipe | null>;

  /**
   * Stars or unstars a recipe and resolves to the updated recipe. Null when the
   * slug is unknown (404). One of the narrow writes an unlocked device makes.
   */
  abstract setFavorite(slug: string, favorite: boolean): Promise<Recipe | null>;

  /** True when this build is allowed to write; screens hide editing otherwise. */
  abstract readonly writable: boolean;
}

/**
 * Talks to `${environment.apiBase}/recipes`.
 *
 * In development the dev server proxies `/api` to the API and attaches the
 * write key, so no secret ever ships in the bundle; a production build can read
 * but is not `writable`.
 */
@Injectable({ providedIn: 'root' })
export class HttpRecipeRepository extends RecipeRepository {
  private readonly http = inject(HttpClient);
  private readonly device = inject(DeviceStore);
  private readonly url = `${environment.apiBase}/recipes`;

  override readonly writable = !environment.production;

  private readonly libraryUrl = `${environment.apiBase}/library`;

  /**
   * The passcode on reads too, once this device is unlocked: the imported
   * cookbooks are private, and the API shows them only to Sam.
   */
  private reading(): Record<string, string> {
    return this.device.headers();
  }

  override async query(query: LibraryQuery): Promise<LibraryPage> {
    const params = libraryParams(query)
      .set('sort', query.sort)
      .set('page', query.page)
      .set('pageSize', query.pageSize);
    const page = await firstValueFrom(this.http.get<LibraryPage>(this.libraryUrl, { params, headers: this.reading() }));
    return { ...page, items: page.items.filter(isRecipe).map(withCookbooks) };
  }

  override summary(cookbooks: readonly string[]): Promise<LibrarySummary> {
    const params = new HttpParams().appendAll({ cookbook: [...cookbooks] });
    return firstValueFrom(this.http.get<LibrarySummary>(`${this.libraryUrl}/summary`, { params, headers: this.reading() }));
  }

  override async surprise(filters: LibraryFilters): Promise<Recipe | null> {
    try {
      const found = await firstValueFrom(
        this.http.get<unknown>(`${this.libraryUrl}/surprise`, { params: libraryParams(filters), headers: this.reading() }),
      );
      return isRecipe(found) ? withCookbooks(found) : null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override async lookup(title: string, sourceUrl: string): Promise<RecipeRepeat | null> {
    const params = new HttpParams().set('title', title).set('sourceUrl', sourceUrl);
    const found = await firstValueFrom(
      this.http.get<RecipeRepeat | null>(`${this.libraryUrl}/lookup`, { params, headers: this.reading() }),
    );
    return found && isRecipe(found.recipe) ? { recipe: withCookbooks(found.recipe), samePage: found.samePage } : null;
  }

  /** In batches of 200, the most the API takes at once. */
  override async getMany(slugs: readonly string[]): Promise<Recipe[]> {
    const found: Recipe[] = [];
    for (let i = 0; i < slugs.length; i += MAX_SLUGS) {
      const params = new HttpParams().appendAll({ slug: slugs.slice(i, i + MAX_SLUGS) });
      const batch = await firstValueFrom(this.http.get<unknown[]>(this.url, { params, headers: this.reading() }));
      found.push(...batch.filter(isRecipe).map(withCookbooks));
    }
    return found;
  }

  override async inCookbook(cookbookId: string): Promise<Recipe[]> {
    const params = new HttpParams().set('cookbook', cookbookId);
    const all = await firstValueFrom(this.http.get<unknown[]>(this.url, { params, headers: this.reading() }));
    return all.filter(isRecipe).map(withCookbooks);
  }

  override async get(slug: string): Promise<Recipe | null> {
    const base = `${this.url}/${encodeURIComponent(slug)}`;
    try {
      const found = await firstValueFrom(
        this.http.get<unknown>(this.writable ? `${base}?includeArchived=true` : base, { headers: this.reading() }),
      );
      return isRecipe(found) ? withCookbooks(found) : null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override create(recipe: Recipe): Promise<Recipe> {
    const params = new HttpParams().set('suffix', 'true');
    return firstValueFrom(this.http.post<Recipe>(this.url, recipe, { params }));
  }

  override async update(recipe: Recipe): Promise<Recipe | null> {
    try {
      return await firstValueFrom(
        this.http.put<Recipe>(`${this.url}/${encodeURIComponent(recipe.slug)}`, recipe),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override async addNote(slug: string, note: string): Promise<Recipe | null> {
    try {
      return await firstValueFrom(
        this.http.post<Recipe>(
          `${this.url}/${encodeURIComponent(slug)}/notes`,
          { note },
          { headers: this.device.headers() },
        ),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override async markCooked(slug: string): Promise<Recipe | null> {
    try {
      return await firstValueFrom(
        this.http.post<Recipe>(
          `${this.url}/${encodeURIComponent(slug)}/cooked`,
          {},
          { headers: this.device.headers() },
        ),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override async setFavorite(slug: string, favorite: boolean): Promise<Recipe | null> {
    try {
      return await firstValueFrom(
        this.http.put<Recipe>(
          `${this.url}/${encodeURIComponent(slug)}/favorite`,
          { favorite },
          { headers: this.device.headers() },
        ),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  override async remove(slug: string): Promise<boolean> {
    try {
      await firstValueFrom(this.http.delete<void>(`${this.url}/${encodeURIComponent(slug)}`));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }
}

/** The slugs one `GET /recipes?slug=` may name. */
const MAX_SLUGS = 200;

/** The filters as `GET /library` reads them; empty ones are left off. */
export function libraryParams(filters: LibraryFilters): HttpParams {
  let params = new HttpParams();
  if (filters.q.trim()) params = params.set('q', filters.q.trim());
  if (filters.have.trim()) params = params.set('have', filters.have);
  for (const group of filters.tagGroups) if (group.length > 0) params = params.append('tag', group.join('|'));
  for (const id of filters.cookbooks) params = params.append('cookbook', id);
  for (const gap of filters.gaps) params = params.append('gap', gap);
  if (filters.favorites) params = params.set('favorites', 'true');
  return params;
}

function isNotFound(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status === 404;
}

/**
 * Backfills `cookbooks` on records stored before cookbooks existed.
 *
 * Runs on every list rather than behind a version flag: it is idempotent, so
 * there is no migration state to get out of step with the data.
 *
 * The test on `Array.isArray` is deliberate, and not a length or truthiness
 * check. An empty array is a decision — the recipe was taken out of its last
 * cookbook — and must survive the round trip. Treating `[]` as absent here would
 * make unfiling a recipe silently undo itself on the next load.
 */
function withCookbooks(recipe: Recipe): Recipe {
  if (Array.isArray(recipe.cookbooks)) return recipe;
  return { ...recipe, cookbooks: [DEFAULT_COOKBOOK_ID] };
}

/**
 * Enough of a shape check to keep a malformed entry from reaching the screens,
 * where a missing `ingredients` array would throw on render.
 *
 * Deliberately says nothing about `cookbooks`: a record without it is the normal
 * migration case rather than a malformed one, and rejecting on it would discard
 * every recipe stored before cookbooks existed. `withCookbooks` above repairs it
 * instead.
 */
function isRecipe(value: unknown): value is Recipe {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<Recipe>;
  return (
    typeof r.slug === 'string' &&
    r.slug.length > 0 &&
    typeof r.title === 'string' &&
    Array.isArray(r.ingredients) &&
    Array.isArray(r.steps)
  );
}

/**
 * Binds the abstract seam to the API implementation. This one line is the swap
 * point between it and a fake in tests.
 */
export const provideHttpRecipes = (): Provider => ({
  provide: RecipeRepository,
  useExisting: HttpRecipeRepository,
});
