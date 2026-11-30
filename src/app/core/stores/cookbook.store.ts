import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { CookbookRepository } from '../cookbook-repository';
import { Cookbook } from '../model/cookbooks.model';
import { Recipe } from '../model/recipes.model';
import { DeviceStore } from './device.store';
import { RecipeStore } from './recipe.store';

/**
 * The cookbooks themselves — Sam's, Bob's, Grandma's.
 *
 * Which recipes belong to a cookbook is not held here: membership lives on the
 * recipe as `Recipe.cookbooks` (design §2), so this store owns identity and
 * naming, and derives anything recipe-shaped from RecipeStore.
 *
 * Deleting a cookbook does not touch recipes (spec §4). The id stays on any
 * recipe that carried it and readers skip ids that resolve to nothing, so a
 * delete is one API call rather than a cascade that could half-finish over the
 * network. The dependency still runs CookbookStore → RecipeStore, never the
 * reverse: `countIn` reads the library summary, and a cookbook made or deleted
 * tells RecipeStore its counts are stale. RecipeStore stays ignorant of
 * cookbooks, handling `cookbooks` as an opaque string list exactly as it
 * handles `tags`; which ones still exist is the API's business.
 *
 * Writes go to the API first and the signal changes only once it has answered,
 * so a rejected write leaves what is on screen matching what is stored.
 */
@Injectable({ providedIn: 'root' })
export class CookbookStore {
  private readonly repo = inject(CookbookRepository);
  private readonly recipes = inject(RecipeStore);

  /** Empty until the API answers; `status` says whether that has happened. */
  private readonly _cookbooks = signal<readonly Cookbook[]>([]);
  private readonly _status = signal<'loading' | 'ready' | 'error'>('loading');
  private inflight: Promise<void> | null = null;

  readonly cookbooks = computed(() => this._cookbooks());
  readonly status = this._status.asReadonly();

  /** Whether this build may write; screens omit create/rename/delete when not. */
  readonly writable = this.repo.writable;

  constructor() {
    void this.load();
    // The private cookbooks are listed only for an unlocked device.
    const device = inject(DeviceStore);
    let unlocked = untracked(device.unlocked);
    effect(() => {
      const now = device.unlocked();
      if (now === unlocked) return;
      unlocked = now;
      untracked(() => void this.load());
    });
  }

  /**
   * True for a recipe filed in a private cookbook: one of the recipe-site
   * imports, whose photo is loaded from its own site rather than through the
   * API, which serves only public recipes' photos.
   */
  holdsPrivate(recipe: Recipe): boolean {
    return recipe.cookbooks.some((id) => this.byId(id)?.private === true);
  }

  /**
   * Fetches the collection and sets `status`. Never rejects — a failure is
   * `status === 'error'`, and calling this again is how the UI retries. While a
   * load is in flight, calling it again returns that same promise.
   */
  load(): Promise<void> {
    // One load at a time: a second caller shares the first's promise, so an
    // older, slower response can never land after a newer one and overwrite it.
    if (this.inflight) return this.inflight;
    this._status.set('loading');
    const run = this.repo.list().then(
      (loaded) => {
        this.setCookbooks(loaded);
        this._status.set('ready');
      },
      () => this._status.set('error'),
    );
    this.inflight = run;
    void run.then(() => (this.inflight = null));
    return run;
  }

  /** Resolves once `status` has left 'loading'. */
  async whenLoaded(): Promise<void> {
    while (this._status() === 'loading' && this.inflight) await this.inflight;
  }

  byId(id: string): Cookbook | undefined {
    return this._cookbooks().find((c) => c.id === id);
  }

  /** How many recipes are filed in a cookbook, for a picker's subtitle, once the library summary is in. */
  countIn(id: string): number {
    return this.recipes.countIn(id);
  }

  /**
   * Adds a cookbook. Returns the id actually used, which may be suffixed to stay
   * unique — the same rule RecipeStore.add uses for slugs, and for the same
   * reason: an id collision would silently merge two cookbooks' memberships.
   * Throws if the API refuses, leaving the list as it was.
   */
  async add(cookbook: Cookbook): Promise<string> {
    const id = this.uniqueId(cookbook.id);
    const stored = await this.repo.create({ ...cookbook, id });
    this.setCookbooks([...this._cookbooks(), stored]);
    this.recipes.cookbooksChanged();
    return id;
  }

  /**
   * Renames a cookbook. Returns false if the id was unknown, here or on the
   * server. Throws if the API refuses.
   */
  async rename(id: string, name: string): Promise<boolean> {
    const current = this.byId(id);
    if (!current) return false;
    const stored = await this.repo.update({ ...current, name });
    if (!stored) return false;
    this._cookbooks.update((list) => list.map((c) => (c.id === id ? stored : c)));
    return true;
  }

  /**
   * Deletes a cookbook. Recipes are not edited: one left carrying the id is
   * simply filed in a cookbook that no longer resolves, and readers skip it.
   *
   * Returns false if the server did not know the id; the stale local entry is
   * dropped either way, since the server has just said it is gone. Throws if
   * the API refuses, leaving the list as it was.
   */
  async remove(id: string): Promise<boolean> {
    const removed = await this.repo.remove(id);
    this.setCookbooks(this._cookbooks().filter((c) => c.id !== id));
    // Its recipes may now be filed in no cookbook that exists.
    this.recipes.cookbooksChanged();
    return removed;
  }

  private setCookbooks(list: readonly Cookbook[]): void {
    this._cookbooks.set(list);
  }

  private uniqueId(desired: string): string {
    const base = desired || 'cookbook';
    if (!this.byId(base)) return base;
    for (let n = 2; ; n++) {
      const candidate = `${base}-${n}`;
      if (!this.byId(candidate)) return candidate;
    }
  }
}
