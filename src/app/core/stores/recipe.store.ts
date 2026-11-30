import {
  Injectable,
  WritableSignal,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { DEFAULT_COOKBOOK_ID } from '../model/cookbooks.model';
import { Recipe } from '../model/recipes.model';
import {
  LibraryFilters,
  LibraryPage,
  LibraryQuery,
  LibrarySort,
  LibrarySummary,
  RecipeRepeat,
} from '../model/library.model';
import { Facet, buildFacets, groupSelection } from '../facets';
import { Coverage } from '../pantry';
import { RecipeRepository } from '../recipe-repository';
import { DeviceStore } from './device.store';

export type { LibrarySort };

/**
 * Library cards per page: divides into the one, two and three columns the grid
 * runs to, so a full page never ends on a ragged row.
 */
export const PAGE_SIZE = 48;

/**
 * In the cookbook selection, stands for "filed in no cookbook", which is how a
 * recipe added from a URL arrives. Not a real id: cookbook ids are never empty.
 */
export const NO_COOKBOOK = '';

type LoadStatus = 'loading' | 'ready' | 'error';

/**
 * The library's `?cookbook=` for every cookbook at once, and for the recipes
 * filed in none. Any other value is a cookbook id; no value at all is
 * DEFAULT_COOKBOOK_ID, Sam's own.
 */
export const SHELF_ALL = 'all';
export const SHELF_NONE = 'none';

/**
 * The shelf a `?cookbook=` value opens, as cookbook ids to select: [] for all
 * of them. `known` is the cookbooks there are, or null before they have
 * loaded; an id that names none of them (a deleted cookbook, an old link)
 * opens every cookbook rather than an empty shelf.
 */
export function shelfFor(param: string | null | undefined, known: ReadonlySet<string> | null): string[] {
  if (param === SHELF_ALL) return [];
  if (param === SHELF_NONE) return [NO_COOKBOOK];
  const id = param || DEFAULT_COOKBOOK_ID;
  return known === null || known.has(id) ? [id] : [];
}

/** The `?cookbook=` value for a selection: the inverse of `shelfFor`. */
export function shelfParam(selected: ReadonlySet<string>): string {
  if (selected.size !== 1) return SHELF_ALL;
  const [id] = selected;
  return id === NO_COOKBOOK ? SHELF_NONE : id;
}

/**
 * The library's question and its answer, and every recipe the app has seen.
 *
 * The collection is 75,000 recipes, so it is never loaded: the API answers the
 * library one page at a time (`GET /library`), sums up the whole collection
 * for the facets (`/library/summary`), and serves recipes by slug. What used to
 * be derived here from the full list is asked of it instead; the rules are the
 * same (core/testing/library-reference.ts keeps them, and the API was checked
 * against it).
 *
 * The page is asked for while a library screen watches it (`watchLibrary`):
 * each change to the search, filters, shelf, sort or page asks again, and a
 * newer question's answer always wins over an older, slower one. Recipes from
 * any answer go into a cache, which is what `bySlug` reads and what a recipe
 * page fills with `open`.
 *
 * Writes go to the API first and the cache changes only once it has answered,
 * so a rejected write leaves what is on screen matching what is stored. Every
 * write makes the page and the summary stale; they are asked again at once if
 * the library is on screen, else when it next is. The search text and the
 * selection are not stored anywhere (§2.2), so a reload lands on the full
 * library rather than on whatever was last filtered.
 */
@Injectable({ providedIn: 'root' })
export class RecipeStore {
  private readonly repo = inject(RecipeRepository);
  private readonly device = inject(DeviceStore);

  /** Whether this build may write; screens omit add/edit/delete when not. */
  readonly writable = this.repo.writable;

  /** Whether this device may make the narrow writes: a writable build, or an unlocked device. */
  readonly canSave = computed(() => this.writable || this.device.unlocked());

  constructor() {
    effect(() => {
      if (this.watchers() === 0) return;
      this.libraryQuery();
      // The menus count what is on the shelf, so a new shelf asks for its summary.
      this.selectedCookbooks();
      untracked(() => {
        void this.refreshLibrary();
        void this.loadSummary();
      });
    });

    // Unlocking shows the private cookbooks and locking hides them, so
    // everything held was asked for as someone else.
    let unlocked = untracked(this.device.unlocked);
    effect(() => {
      const now = this.device.unlocked();
      if (now === unlocked) return;
      unlocked = now;
      untracked(() => this.accessChanged());
    });
  }

  /**
   * Bumped whenever this device locks or unlocks, for what holds recipes by
   * slug (the shopping list) to ask for them again.
   */
  readonly access = signal(0);

  /**
   * Forgets every recipe but the ones opened on screen (and their parts),
   * which are asked for again quietly: the page stays as it is, with any
   * message it is showing, until the answer says a recipe is gone. The page
   * and the summary are asked again too.
   */
  private accessChanged(): void {
    const onScreen = [...this.opened()].filter(([, status]) => status === 'ready').map(([slug]) => slug);
    const keep = new Set(
      onScreen.flatMap((slug) => [slug, ...(this.cache().get(slug)?.components ?? []).map((c) => c.slug)]),
    );
    this.cache.update((cache) => new Map([...cache].filter(([slug]) => keep.has(slug))));
    for (const slug of onScreen) void this.recheck(slug);
    this.access.update((n) => n + 1);
    this.stale();
  }

  /** Asks for a recipe again without a loading state; a recipe no longer shown to this device is dropped. */
  private async recheck(slug: string): Promise<void> {
    try {
      const recipe = await this.repo.get(slug);
      if (recipe) this.remember([recipe]);
      else this.forget(slug);
    } catch {
      // Unreachable: keep what is on screen.
    }
  }

  // --- Recipes seen -------------------------------------------------------

  /** Every recipe any answer has carried, archived ones included, by slug. */
  private readonly cache = signal<ReadonlyMap<string, Recipe>>(new Map());
  private readonly opened = signal<ReadonlyMap<string, LoadStatus>>(new Map());
  private readonly openings = new Map<string, Promise<Recipe | null>>();

  private remember(recipes: readonly Recipe[]): void {
    if (recipes.length === 0) return;
    this.cache.update((cache) => {
      const next = new Map(cache);
      for (const recipe of recipes) next.set(recipe.slug, recipe);
      return next;
    });
  }

  private forget(slug: string): void {
    this.cache.update((cache) => {
      const next = new Map(cache);
      next.delete(slug);
      return next;
    });
  }

  /** A recipe the app has, unless archived. Components too, so a parent can show its parts. */
  bySlug(slug: string): Recipe | undefined {
    const recipe = this.cache().get(slug);
    return recipe && !recipe.archived ? recipe : undefined;
  }

  /**
   * A recipe's embedded sub-recipes, in order, as far as they are loaded
   * (`open` loads them with the parent). A component that is missing or
   * archived is skipped rather than failing the parent. The label falls back to
   * the component's own title.
   */
  componentsOf(slug: string): { label: string; recipe: Recipe }[] {
    const parts: { label: string; recipe: Recipe }[] = [];
    for (const ref of this.bySlug(slug)?.components ?? []) {
      const recipe = this.bySlug(ref.slug);
      if (recipe) parts.push({ label: ref.label || recipe.title, recipe });
    }
    return parts;
  }

  /**
   * Where a recipe opened by slug stands: 'ready' once it is here, or once the
   * API has said there is no such recipe (then `bySlug` is undefined). An
   * `open` under way or failed says so even when a library page already
   * brought the recipe: it is reading what that page left out (its components)
   * or retrying, and the screen must wait or say it could not.
   */
  statusOf(slug: string): LoadStatus {
    const opened = this.opened().get(slug);
    if (opened === 'loading' || opened === 'error') return opened;
    if (this.bySlug(slug)) return 'ready';
    return opened ?? 'loading';
  }

  /**
   * Loads one recipe and its components, for the pages that show one. Resolves
   * to the recipe, or null when there is none or the API could not be reached
   * (`statusOf` tells them apart). Never rejects. A recipe already here is not
   * asked for again unless `force`, which is how a page retries.
   */
  open(slug: string, { force = false } = {}): Promise<Recipe | null> {
    const have = this.bySlug(slug);
    const partsHere = (have?.components ?? []).every((c) => this.cache().has(c.slug));
    if (have && partsHere && !force) {
      // Opened from what a page brought: on screen all the same, for accessChanged.
      if (untracked(this.opened).get(slug) !== 'ready') this.setOpened(slug, 'ready');
      return Promise.resolve(have);
    }
    const running = this.openings.get(slug);
    if (running) return running;

    this.setOpened(slug, 'loading');
    const run = (async () => {
      try {
        const recipe = await this.repo.get(slug);
        if (recipe) {
          const parts = (recipe.components ?? []).map((c) => c.slug);
          this.remember([recipe, ...(parts.length > 0 ? await this.repo.getMany(parts) : [])]);
        } else {
          this.forget(slug);
        }
        this.setOpened(slug, 'ready');
        return this.bySlug(slug) ?? null;
      } catch {
        this.setOpened(slug, 'error');
        return null;
      } finally {
        this.openings.delete(slug);
      }
    })();
    this.openings.set(slug, run);
    return run;
  }

  private setOpened(slug: string, status: LoadStatus): void {
    this.opened.update((map) => new Map(map).set(slug, status));
  }

  /**
   * Loads the recipes among these slugs that are not here yet, for the screens
   * that hold a list of slugs (the shopping list, old favorites). Resolves to
   * false when the API could not be reached. Never rejects.
   */
  async ensure(slugs: readonly string[]): Promise<boolean> {
    const missing = [...new Set(slugs)].filter((slug) => !this.cache().has(slug));
    if (missing.length === 0) return true;
    try {
      const found = await this.repo.getMany(missing);
      const parts = found
        .flatMap((r) => (r.components ?? []).map((c) => c.slug))
        .filter((slug) => !this.cache().has(slug) && !found.some((r) => r.slug === slug));
      this.remember([...found, ...(parts.length > 0 ? await this.repo.getMany(parts) : [])]);
      return true;
    } catch {
      return false;
    }
  }

  /** Starred on the server, so the same on every device. */
  isFav(slug: string): boolean {
    return this.bySlug(slug)?.favorite === true;
  }

  // --- The question -------------------------------------------------------

  readonly query = signal('');
  /**
   * Multi-select across grouped facets. Selections widen within a facet and
   * narrow across facets — see core/facets.ts for why.
   */
  readonly selectedTags = signal<ReadonlySet<string>>(new Set());
  readonly favsOnly = signal(false);
  /** Selected gap keys from the Needs-work facet: derived from the recipe, so held apart from tags. */
  readonly selectedGaps = signal<ReadonlySet<string>>(new Set());
  /** Selected cookbook ids. Compared as-is: ids are not lowercased like tags. */
  readonly selectedCookbooks = signal<ReadonlySet<string>>(new Set());

  /**
   * The library's `?cookbook=` as it last stood, for the links back to it from
   * other screens, so leaving a recipe returns to the shelf it was found on.
   * Null until the library has been shown: a link then carries no cookbook,
   * and the library opens on the default one.
   */
  readonly libraryShelf = signal<string | null>(null);

  /** Query params for a link to the library: its shelf as it last stood. */
  readonly libraryParams = computed(() => ({ cookbook: this.libraryShelf() }));

  /**
   * What the search box means: a text search, or a list of what is in the
   * kitchen ("what can I make", roadmap item 12).
   */
  readonly mode = signal<'search' | 'have'>('search');

  /** A view preference rather than a filter, so `reset()` leaves it alone. */
  readonly sort = signal<LibrarySort>('default');

  readonly selectedCount = computed(
    () => this.selectedTags().size + this.selectedGaps().size + this.selectedCookbooks().size,
  );

  /**
   * The library page, from 1. It goes back to 1 whenever the question changes
   * (search, filters, cookbook, sort or mode) but not when the recipes do, so
   * starring a recipe or coming back from one leaves you where you were.
   */
  readonly page = linkedSignal({
    source: () => [
      this.query(),
      this.selectedTags(),
      this.selectedGaps(),
      this.selectedCookbooks(),
      this.favsOnly(),
      this.mode(),
      this.sort(),
    ],
    computation: () => 1,
  });

  /**
   * The filters as the API takes them. In have mode the text is a list of
   * ingredients and results rank by how much of each recipe it covers;
   * otherwise it is searched for in titles, tags and ingredient names (§6.1).
   * Debouncing the text is the caller's business.
   */
  readonly filters = computed<LibraryFilters>(() => {
    const have = this.mode() === 'have';
    return {
      q: have ? '' : this.query(),
      have: have ? this.query() : '',
      // OR within a facet, AND across facets: the API is sent the groups.
      tagGroups: [...groupSelection(this.selectedTags()).values()].map((group) => [...group]),
      cookbooks: [...this.selectedCookbooks()],
      gaps: [...this.selectedGaps()],
      favorites: this.favsOnly(),
    };
  });

  private readonly libraryQuery = computed<LibraryQuery>(() => ({
    ...this.filters(),
    // Have mode ranks by coverage, so a sort there would do nothing.
    sort: this.mode() === 'search' ? this.sort() : 'default',
    page: this.page(),
    pageSize: PAGE_SIZE,
  }));

  // --- The answer ---------------------------------------------------------

  private readonly answer = signal<LibraryPage | null>(null);
  private readonly _status = signal<LoadStatus>('loading');
  private readonly _refreshing = signal(false);
  private readonly watchers = signal(0);
  /** The question last sent, as JSON; null when the next must be sent whatever it is. */
  private asked: string | null = null;
  private latest: Promise<void> = Promise.resolve();

  /** The library page's state: 'loading' until its first answer. */
  readonly status = this._status.asReadonly();

  /** True while a newer question is out and the last answer is still on screen. */
  readonly refreshing = this._refreshing.asReadonly();

  /** The recipes on the current page, each as the cache has it now (so a star shows at once). */
  readonly pageResults = computed(() => {
    const cache = this.cache();
    return (this.answer()?.items ?? [])
      .map((r) => cache.get(r.slug) ?? r)
      .filter((r) => !r.archived);
  });

  /** How many recipes the question matches in all. */
  readonly total = computed(() => this.answer()?.total ?? 0);

  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.total() / PAGE_SIZE)));

  /** The page actually shown, which the API keeps within the pages there are. */
  readonly currentPage = computed(() => this.answer()?.page ?? 1);

  /** Each shown recipe's coverage, by slug. Empty outside have mode. */
  readonly coverage = computed<ReadonlyMap<string, Coverage>>(
    () => new Map(Object.entries(this.answer()?.coverage ?? {})),
  );

  /**
   * Asks for the page while a library screen is up; call the returned
   * function when it goes. The summary is asked for too if it is missing or stale.
   */
  watchLibrary(): () => void {
    this.watchers.update((n) => n + 1);
    void this.loadSummary();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.watchers.update((n) => n - 1);
    };
  }

  /** Asks the API for the current question's page unless that question is already out or answered. */
  private refreshLibrary(force = false): Promise<void> {
    const query = untracked(this.libraryQuery);
    const key = JSON.stringify(query);
    if (!force && key === this.asked) return this.latest;
    this.asked = key;
    if (untracked(this.answer)) this._refreshing.set(true);
    else this._status.set('loading');

    const run = this.repo.query(query).then(
      (answer) => {
        if (this.asked !== key) return;
        this.remember(answer.items);
        this.answer.set(answer);
        this._status.set('ready');
        this._refreshing.set(false);
      },
      () => {
        if (this.asked !== key) return;
        // Asked again on the next try rather than taken as answered.
        this.asked = null;
        this._status.set('error');
        this._refreshing.set(false);
      },
    );
    this.latest = run;
    return run;
  }

  /**
   * Asks for the current page again, and the summary if it failed. Never
   * rejects — a failure is `status === 'error'`, and calling this again is how
   * the UI retries.
   */
  load(): Promise<void> {
    if (this._summaryStatus() === 'error') void this.loadSummary(true);
    return this.refreshLibrary(true);
  }

  /** Resolves once the current question has its answer (or has failed). */
  async whenLoaded(): Promise<void> {
    void this.refreshLibrary();
    for (let waiting = this.latest; ; waiting = this.latest) {
      await waiting;
      if (waiting === this.latest) return;
    }
  }

  // --- The menus' counts --------------------------------------------------

  private readonly summary = signal<LibrarySummary | null>(null);
  private readonly _summaryStatus = signal<LoadStatus>('loading');
  private summaryStale = false;
  /** The shelf the summary on hand is for, as JSON. */
  private summaryShelf: string | null = null;
  private summaryInflight: { shelf: string; run: Promise<LibrarySummary | null> } | null = null;

  /** 'loading' until the first summary; a failed refresh keeps the last one. */
  readonly summaryStatus = this._summaryStatus.asReadonly();

  /**
   * The tags and their counts on the shelf being browsed, and the collection's
   * own counts. Resolves to null when the API could not be reached. Never
   * rejects. Asks again only for another shelf, when stale, or with `force`.
   */
  loadSummary(force = false): Promise<LibrarySummary | null> {
    const shelf = [...untracked(this.selectedCookbooks)].sort();
    const key = JSON.stringify(shelf);
    // One in flight already: share it, unless it is for another shelf or was
    // asked before a write made it stale; then ask again once it is in.
    if (this.summaryInflight) {
      if (!force && !this.summaryStale && this.summaryInflight.shelf === key) return this.summaryInflight.run;
      return this.summaryInflight.run.then(() => this.loadSummary(force));
    }
    const have = untracked(this.summary);
    if (have && this.summaryShelf === key && !this.summaryStale && !force) return Promise.resolve(have);
    if (!have) this._summaryStatus.set('loading');
    this.summaryStale = false;
    const run = this.repo.summary(shelf).then(
      (summary) => {
        this.summary.set(summary);
        this.summaryShelf = key;
        this._summaryStatus.set('ready');
        return summary;
      },
      () => {
        if (!untracked(this.summary)) this._summaryStatus.set('error');
        return null;
      },
    );
    this.summaryInflight = { shelf: key, run };
    void run.then(() => (this.summaryInflight = null));
    return run;
  }

  /** Every tag in use on the shelf, lowercase and sorted (§4.1); display title-cases via `tagLabel`. */
  readonly tags = computed(() => this.summary()?.tags ?? []);

  /** How many of the shelf's recipes carry each tag, for the counts beside the options. */
  readonly tagCounts = computed<Readonly<Record<string, number>>>(() => this.summary()?.tagCounts ?? {});

  /**
   * The filter controls, grouped and pruned to what the shelf has. A tag still
   * selected from another shelf stays offered, so it can be seen and cleared.
   */
  readonly facets = computed<Facet[]>(() => buildFacets([...this.tags(), ...this.selectedTags()]));

  /** Every recipe in the collection, whatever the shelf. */
  readonly collectionTotal = computed(() => this.summary()?.total ?? 0);

  /** How many of the shelf's recipes carry each gap, for the counts beside the options. */
  readonly gapCounts = computed<Record<string, number>>(() => ({
    method: 0,
    steps: 0,
    photo: 0,
    ...this.summary()?.gaps,
  }));

  /** Recipes filed in no cookbook that still exists. */
  readonly unfiledCount = computed(() => this.summary()?.unfiled ?? 0);

  readonly favCount = computed(() => this.summary()?.favorites ?? 0);

  /** How many recipes are filed in a cookbook, once the summary is in. */
  countIn(cookbookId: string): number {
    return this.summary()?.cookbooks[cookbookId] ?? 0;
  }

  /** Every recipe filed in one cookbook, for the book. Rejects if the API refuses (one too big to send). */
  async inCookbook(cookbookId: string): Promise<Recipe[]> {
    const recipes = await this.repo.inCookbook(cookbookId);
    this.remember(recipes);
    return recipes;
  }

  /**
   * A random recipe from what the library is showing now, components left out
   * (they are parts of other recipes, not something to cook on their own).
   * Null when there is none or the API could not be reached.
   */
  async surprise(): Promise<Recipe | null> {
    try {
      const pick = await this.repo.surprise(untracked(this.filters));
      if (pick) this.remember([pick]);
      return pick;
    } catch {
      return null;
    }
  }

  /**
   * A recipe a new one repeats: one from the same page, or else one with the
   * same title. Null when neither, or when the API could not be asked.
   */
  async findRepeat(title: string, sourceUrl: string): Promise<RecipeRepeat | null> {
    try {
      const found = await this.repo.lookup(title, sourceUrl);
      if (found) this.remember([found.recipe]);
      return found;
    } catch {
      return null;
    }
  }

  // --- Writes -------------------------------------------------------------

  /** The page and summary no longer match what is stored: ask again now if on screen, else next time. */
  private stale(): void {
    this.asked = null;
    this.summaryStale = true;
    if (untracked(this.watchers) > 0) {
      void this.refreshLibrary();
      void this.loadSummary();
    }
  }

  /**
   * Adds a recipe from the create flow. Returns the slug actually used: the API
   * files a taken slug under the first free slug-2, slug-3, …, against every
   * recipe it has, archived ones included. Throws if the API refuses.
   */
  async add(recipe: Recipe): Promise<string> {
    const stored = await this.repo.create(recipe);
    this.remember([stored]);
    this.stale();
    return stored.slug;
  }

  /**
   * Removes a recipe. Returns false if the server did not know the slug; the
   * stale local entry is dropped either way, since the server has just said it
   * is gone. Throws if the API refuses, leaving everything as it was.
   */
  async remove(slug: string): Promise<boolean> {
    const removed = await this.repo.remove(slug);
    this.forget(slug);
    this.stale();
    return removed;
  }

  /**
   * Replaces a recipe the app has, matched on slug. Archived records are found
   * too, so `archive` can reach them and a record sent with `archived: false`
   * would restore one. Returns false if the slug is not here or unknown on the
   * server. Throws if the API refuses.
   *
   * `base` is the copy the change was built from — the editor's copy as it
   * loaded; by default, the one cached here. See `withDeviceWrites`.
   */
  async update(recipe: Recipe, base?: Recipe): Promise<boolean> {
    const cached = this.cache().get(recipe.slug);
    if (!cached) return false;
    const stored = await this.repo.update(await this.withDeviceWrites(recipe, base ?? cached));
    if (!stored) return false;
    this.remember([stored]);
    this.stale();
    return true;
  }

  /**
   * A full write sends the whole record, so a copy loaded before a device added
   * a note, counted a cook or starred the recipe would silently undo it. Just
   * before writing, this reads the server's copy and carries over its `cooked`,
   * `lastCooked` and `favorite`, and appends the notes it has that `base` did
   * not — the ones added since — in the server's order. A note the user deleted
   * from `base` is not in that difference, so it stays deleted.
   *
   * If the read fails the record goes as it is, as it did before: a flaky read
   * must not stop a save.
   */
  private async withDeviceWrites(recipe: Recipe, base: Recipe): Promise<Recipe> {
    let server: Recipe | null;
    try {
      server = await this.repo.get(recipe.slug);
    } catch {
      return recipe;
    }
    if (!server) return recipe;

    // A multiset difference, so a note repeated on the server is counted fairly.
    const known = new Map<string, number>();
    for (const note of base.notes) known.set(note, (known.get(note) ?? 0) + 1);
    const added = server.notes.filter((note) => {
      const left = known.get(note) ?? 0;
      if (left === 0) return true;
      known.set(note, left - 1);
      return false;
    });

    const merged: Recipe = {
      ...recipe,
      cooked: server.cooked,
      notes: [...recipe.notes, ...added],
    };
    if (server.lastCooked) merged.lastCooked = server.lastCooked;
    else delete merged.lastCooked;
    if (server.favorite !== undefined) merged.favorite = server.favorite;
    else delete merged.favorite;
    return merged;
  }

  /**
   * Adds a quick note. Trims first; a blank note is false with no request. On
   * success the record is replaced by the server's copy. A 403 means the stored
   * passcode is no longer good, so the device locks itself before the error is
   * rethrown; a 429 records the wait the server asked for. Returns false when
   * the slug is unknown, here or on the server.
   */
  async addNote(slug: string, note: string): Promise<boolean> {
    const text = note.trim();
    if (!text) return false;
    return this.deviceWrite(slug, () => this.repo.addNote(slug, text));
  }

  /** Flips the star, by the same rules as `addNote`. False when the slug is unknown. */
  toggleFav(slug: string): Promise<boolean> {
    return this.setFavorite(slug, !this.isFav(slug));
  }

  /** Sets the star, by the same rules as `addNote`. False when the slug is unknown. */
  setFavorite(slug: string, favorite: boolean): Promise<boolean> {
    return this.deviceWrite(slug, () => this.repo.setFavorite(slug, favorite));
  }

  /**
   * Counts a recipe as cooked, by the same rules as `addNote`. Returns false
   * when the slug is unknown, here or on the server.
   */
  async markCooked(slug: string): Promise<boolean> {
    return this.deviceWrite(slug, () => this.repo.markCooked(slug));
  }

  /**
   * The one path for the narrow writes a device makes: false (with no request)
   * when the slug is not here, the server's copy replaces ours on success, a
   * 403 locks the device and a 429 records the wait, both rethrown. False too
   * when the server no longer has the recipe.
   */
  private async deviceWrite(slug: string, write: () => Promise<Recipe | null>): Promise<boolean> {
    if (!this.cache().has(slug)) return false;
    let stored: Recipe | null;
    try {
      stored = await write();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      if (status === 403) this.device.lock();
      if (status === 429) this.device.recordLockout(err);
      throw err;
    }
    if (!stored) return false;
    this.remember([stored]);
    this.stale();
    return true;
  }

  /**
   * Soft-deletes a recipe: sets `archived` and sends the whole record, so it
   * disappears from every screen but stays stored. Favorites and list entries
   * are kept; they just stop resolving while it is archived.
   *
   * Returns false when the slug is unknown, here or on the server. Throws if the
   * API refuses, leaving everything as it was.
   */
  async archive(slug: string): Promise<boolean> {
    const recipe = this.cache().get(slug);
    if (!recipe) return false;
    return this.update({ ...recipe, archived: true });
  }

  /**
   * Files a recipe into a cookbook.
   *
   * Returns false when the slug is unknown or the recipe is already filed there,
   * so a repeat call is a no-op rather than a duplicate id — every count derived
   * from membership would otherwise double for that recipe. Throws if the API
   * refuses, leaving the recipe's cookbooks as they were.
   */
  async addToCookbook(slug: string, cookbookId: string): Promise<boolean> {
    const recipe = this.bySlug(slug);
    if (!recipe || recipe.cookbooks.includes(cookbookId)) return false;
    return this.update({ ...recipe, cookbooks: [...recipe.cookbooks, cookbookId] });
  }

  /**
   * Takes a recipe out of a cookbook, leaving the recipe alone. Removing its
   * last cookbook is allowed — an unfiled recipe is still yours.
   *
   * Returns false when the slug is unknown or it was never filed there. Throws
   * if the API refuses.
   */
  async removeFromCookbook(slug: string, cookbookId: string): Promise<boolean> {
    const recipe = this.bySlug(slug);
    if (!recipe || !recipe.cookbooks.includes(cookbookId)) return false;
    return this.update({
      ...recipe,
      cookbooks: recipe.cookbooks.filter((id) => id !== cookbookId),
    });
  }

  /** A cookbook was made, renamed or deleted: the unfiled count and the per-cookbook counts may change. */
  cookbooksChanged(): void {
    this.stale();
  }

  // --- Selection ----------------------------------------------------------

  setQuery(query: string): void {
    this.query.set(query);
  }

  /** The selection set a facet's options live in. */
  private selectionFor(facet: Facet): WritableSignal<ReadonlySet<string>> {
    switch (facet.kind) {
      case 'gap':
        return this.selectedGaps;
      case 'cookbook':
        return this.selectedCookbooks;
      default:
        return this.selectedTags;
    }
  }

  /** Tag and gap keys are case-blind; cookbook ids are used exactly as given. */
  private static optionKey(facet: Facet, option: string): string {
    return facet.kind === 'cookbook' ? option : option.toLowerCase();
  }

  /** True when the option is on, for any kind of facet. */
  isOptionSelected(facet: Facet, option: string): boolean {
    return this.selectionFor(facet)().has(RecipeStore.optionKey(facet, option));
  }

  toggleOption(facet: Facet, option: string): void {
    const target = this.selectionFor(facet);
    const next = new Set(target());
    const key = RecipeStore.optionKey(facet, option);
    if (!next.delete(key)) next.add(key);
    target.set(next);
  }

  isTagSelected(tag: string): boolean {
    return this.selectedTags().has(tag.toLowerCase());
  }

  toggleTag(tag: string): void {
    const next = new Set(this.selectedTags());
    const key = tag.toLowerCase();
    if (!next.delete(key)) next.add(key);
    this.selectedTags.set(next);
  }

  /** Clears one facet's selections, leaving the others alone. */
  clearFacet(facet: Facet): void {
    const target = this.selectionFor(facet);
    const next = new Set(target());
    for (const option of facet.options) next.delete(RecipeStore.optionKey(facet, option));
    target.set(next);
  }

  clearTags(): void {
    this.selectedTags.set(new Set());
    this.selectedGaps.set(new Set());
    this.selectedCookbooks.set(new Set());
  }

  /** How many of a facet's options are currently on, for its button badge. */
  facetCount(facet: Facet): number {
    const selected = this.selectionFor(facet)();
    return facet.options.reduce(
      (n, o) => n + (selected.has(RecipeStore.optionKey(facet, o)) ? 1 : 0),
      0,
    );
  }

  toggleFavsOnly(): void {
    this.favsOnly.update((v) => !v);
  }

  reset(): void {
    this.query.set('');
    this.selectedTags.set(new Set());
    this.selectedGaps.set(new Set());
    this.selectedCookbooks.set(new Set());
    this.favsOnly.set(false);
    this.mode.set('search');
  }
}

/** Stored lowercase, displayed title-cased (§4.1). */
export function tagLabel(tag: string): string {
  return tag.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
