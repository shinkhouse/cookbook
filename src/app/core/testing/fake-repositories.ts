import { Provider, inject } from '@angular/core';
import { CookbookRepository } from '../cookbook-repository';
import { Cookbook, CookbookSeed } from '../model/cookbooks.model';
import {
  LibraryFilters,
  LibraryPage,
  LibraryQuery,
  LibrarySummary,
  RecipeRepeat,
} from '../model/library.model';
import { Recipes } from '../mock/recipes.mock';
import { Recipe } from '../model/recipes.model';
import { RecipeRepository } from '../recipe-repository';
import { answerQuery, findRepeat, pickSurprise, summarize } from './library-reference';

/** What the API answers for a duplicate id. */
function conflict(): Error {
  return Object.assign(new Error('conflict'), { status: 409 });
}

/**
 * In-memory stand-in for the API, with the same contract: null/false only for a
 * missing id, a rejection for everything else. `failNext` is how a test makes
 * "everything else" happen.
 */
export class FakeCookbookRepository extends CookbookRepository {
  private items: Cookbook[];
  private pending: { error: unknown } | null = null;

  override writable = true;

  constructor(seed: Cookbook[] = CookbookSeed) {
    super();
    this.items = seed.map((c) => ({ ...c }));
  }

  /** The next call of any method rejects with this, then behaviour returns to normal. */
  failNext(error: unknown): void {
    this.pending = { error };
  }

  override async list(): Promise<Cookbook[]> {
    this.maybeFail();
    return this.items.map((c) => ({ ...c }));
  }

  /** The ids there are now, for the recipe fake's "filed in no cookbook". */
  ids(): string[] {
    return this.items.map((c) => c.id);
  }

  override async create(cookbook: Cookbook): Promise<Cookbook> {
    this.maybeFail();
    if (this.items.some((c) => c.id === cookbook.id)) throw conflict();
    this.items.push({ ...cookbook });
    return { ...cookbook };
  }

  override async update(cookbook: Cookbook): Promise<Cookbook | null> {
    this.maybeFail();
    const i = this.items.findIndex((c) => c.id === cookbook.id);
    if (i < 0) return null;
    this.items[i] = { ...cookbook };
    return { ...cookbook };
  }

  override async remove(id: string): Promise<boolean> {
    this.maybeFail();
    const before = this.items.length;
    this.items = this.items.filter((c) => c.id !== id);
    return this.items.length < before;
  }

  private maybeFail(): void {
    if (!this.pending) return;
    const { error } = this.pending;
    this.pending = null;
    throw error;
  }
}

/**
 * Tests that need `failNext` before the store loads construct the fake first
 * and pass it in.
 */
export function provideFakeCookbooks(fake?: FakeCookbookRepository): Provider[] {
  return [{ provide: CookbookRepository, useValue: fake ?? new FakeCookbookRepository() }];
}

/**
 * In-memory stand-in for the recipe API, with the same contract as the cookbook
 * fake: null/false only for a missing slug, a rejection for everything else.
 * Seeded from the bundled recipes by default, so store tests that do not care
 * about the data still have a realistic library.
 *
 * The library questions are answered by library-reference.ts, the old
 * client-side code the API was checked against. "Filed in no cookbook" is
 * measured against the cookbook fake when one is provided alongside (see
 * provideFakeRecipes), else against the seed's cookbooks.
 */
export class FakeRecipeRepository extends RecipeRepository {
  private items: Recipe[];
  private pending: { error: unknown } | null = null;
  private pendingGet: { error: unknown } | null = null;
  private cookbookIds: () => readonly string[] = () => CookbookSeed.map((c) => c.id);

  override writable = true;

  /** How many times each read was made, for tests that count requests. */
  readonly calls = { query: 0, summary: 0, getMany: 0, get: 0 };

  /** Picks the surprise; tests set it to choose. */
  rand: () => number = Math.random;

  constructor(seed: Recipe[] = Recipes) {
    super();
    this.items = seed.map((r) => ({ ...r }));
  }

  /** Measure "filed in no cookbook" against these cookbooks from now on. */
  linkCookbooks(cookbooks: FakeCookbookRepository): void {
    this.cookbookIds = () => cookbooks.ids();
  }

  /** Every stored recipe, archived included: what a test checks the server has. */
  stored(): Recipe[] {
    return this.items.map((r) => ({ ...r }));
  }

  private visible(): Recipe[] {
    return this.items.filter((r) => !r.archived).map((r) => ({ ...r }));
  }

  private known(): ReadonlySet<string> {
    return new Set(this.cookbookIds());
  }

  override async query(query: LibraryQuery): Promise<LibraryPage> {
    this.calls.query++;
    this.maybeFail();
    return answerQuery(this.visible(), this.known(), query);
  }

  override async summary(cookbooks: readonly string[] = []): Promise<LibrarySummary> {
    this.calls.summary++;
    this.maybeFail();
    return summarize(this.visible(), this.known(), cookbooks);
  }

  override async surprise(filters: LibraryFilters): Promise<Recipe | null> {
    this.maybeFail();
    return pickSurprise(this.visible(), this.known(), filters, this.rand);
  }

  override async lookup(title: string, sourceUrl: string): Promise<RecipeRepeat | null> {
    this.maybeFail();
    return findRepeat(this.visible(), title, sourceUrl);
  }

  override async getMany(slugs: readonly string[]): Promise<Recipe[]> {
    this.calls.getMany++;
    this.maybeFail();
    const bySlug = new Map(this.visible().map((r) => [r.slug, r]));
    return slugs.map((slug) => bySlug.get(slug)).filter((r): r is Recipe => !!r);
  }

  override async inCookbook(cookbookId: string): Promise<Recipe[]> {
    this.maybeFail();
    return this.visible().filter((r) => r.cookbooks.includes(cookbookId));
  }

  /** The next call of any method rejects with this, then behaviour returns to normal. */
  failNext(error: unknown): void {
    this.pending = { error };
  }

  /**
   * The next `get` rejects with this. Apart from `failNext` because the store
   * reads a fresh copy before every full write: `failNext` must keep failing the
   * write itself, which is what the tests using it mean.
   */
  failNextGet(error: unknown): void {
    this.pendingGet = { error };
  }

  override async get(slug: string): Promise<Recipe | null> {
    this.calls.get++;
    if (this.pendingGet) {
      const { error } = this.pendingGet;
      this.pendingGet = null;
      throw error;
    }
    const found = this.items.find((r) => r.slug === slug);
    return found ? { ...found, notes: [...found.notes] } : null;
  }

  /** As the API with ?suffix=true: a taken slug becomes the first free slug-2, slug-3, … */
  override async create(recipe: Recipe): Promise<Recipe> {
    this.maybeFail();
    const taken = (slug: string) => this.items.some((r) => r.slug === slug);
    let slug = recipe.slug;
    for (let n = 2; taken(slug); n++) slug = `${recipe.slug}-${n}`;
    const stored = { ...recipe, slug };
    this.items.push(stored);
    return { ...stored };
  }

  override async update(recipe: Recipe): Promise<Recipe | null> {
    this.maybeFail();
    const i = this.items.findIndex((r) => r.slug === recipe.slug);
    if (i < 0) return null;
    this.items[i] = { ...recipe };
    return { ...recipe };
  }

  override async addNote(slug: string, note: string): Promise<Recipe | null> {
    this.maybeFail();
    const i = this.items.findIndex((r) => r.slug === slug);
    if (i < 0) return null;
    this.items[i] = { ...this.items[i], notes: [...this.items[i].notes, note] };
    return { ...this.items[i] };
  }

  override async markCooked(slug: string): Promise<Recipe | null> {
    this.maybeFail();
    const i = this.items.findIndex((r) => r.slug === slug);
    if (i < 0) return null;
    this.items[i] = {
      ...this.items[i],
      cooked: this.items[i].cooked + 1,
      lastCooked: new Date().toISOString(),
    };
    return { ...this.items[i] };
  }

  override async setFavorite(slug: string, favorite: boolean): Promise<Recipe | null> {
    this.maybeFail();
    const i = this.items.findIndex((r) => r.slug === slug);
    if (i < 0) return null;
    this.items[i] = { ...this.items[i], favorite };
    return { ...this.items[i] };
  }

  override async remove(slug: string): Promise<boolean> {
    this.maybeFail();
    const before = this.items.length;
    this.items = this.items.filter((r) => r.slug !== slug);
    return this.items.length < before;
  }

  private maybeFail(): void {
    if (!this.pending) return;
    const { error } = this.pending;
    this.pending = null;
    throw error;
  }
}

/**
 * As `provideFakeCookbooks`: pass a fake in when a test needs `failNext` early.
 * A cookbook fake provided alongside is linked, so deleting a cookbook there
 * leaves its recipes unfiled here, as the API does.
 */
export function provideFakeRecipes(fake?: FakeRecipeRepository): Provider[] {
  return [
    {
      provide: RecipeRepository,
      useFactory: () => {
        const recipes = fake ?? new FakeRecipeRepository();
        const cookbooks = inject(CookbookRepository, { optional: true });
        if (cookbooks instanceof FakeCookbookRepository) recipes.linkCookbooks(cookbooks);
        return recipes;
      },
    },
  ];
}
