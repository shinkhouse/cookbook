import { TestBed } from '@angular/core/testing';
import { Recipes } from '../mock/recipes.mock';
import { DEFAULT_COOKBOOK_ID } from '../model/cookbooks.model';
import { LibraryPage, LibraryQuery, LibrarySummary } from '../model/library.model';
import { Recipe, RecipeTemplate } from '../model/recipes.model';
import {
  FakeCookbookRepository,
  FakeRecipeRepository,
  provideFakeCookbooks,
  provideFakeRecipes,
} from '../testing/fake-repositories';
import { allResults, allSlugs } from '../testing/store-helpers';
import { Storage } from '../storage';
import { CookbookStore } from './cookbook.store';
import { DeviceStore } from './device.store';
import { ListStore, OTHER_AISLE, boughtKey } from './list.store';
import { PrefsStore } from './prefs.store';
import { NO_COOKBOOK, PAGE_SIZE, RecipeStore, shelfFor, shelfParam, tagLabel } from './recipe.store';

/** A complete recipe; the fixtures below each take one thing away. */
function fixture(slug: string, over: Partial<Recipe> = {}): Recipe {
  return {
    slug,
    title: slug,
    tags: ['dinner'],
    time: '20 min',
    servings: 2,
    cooked: 0,
    blurb: '',
    desc: '',
    ingredients: [{ qty: 1, unit: 'cup', name: 'water', aisle: 'pantry' }],
    steps: ['Boil it.'],
    notes: [],
    cookbooks: [DEFAULT_COOKBOOK_ID],
    photo: 'photo.jpg',
    ...over,
  };
}

/** One recipe per gap, so each assertion below has a known right answer. */
const GAP_FIXTURES: Recipe[] = [
  fixture('no-method', { steps: [] }),
  fixture('thin-steps', {
    steps: ['Mix.', 'Bake.'],
    ingredients: Array.from({ length: 8 }, (_, i) => ({
      qty: 1,
      unit: 'cup',
      name: `thing-${i}`,
      aisle: 'pantry' as const,
    })),
  }),
  fixture('no-photo', { photo: undefined }),
];

function conflict(): Error {
  return Object.assign(new Error('conflict'), { status: 409 });
}

/** Lets the API answers settle: the fake answers in microtasks. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

/**
 * A fake whose next `query` waits until `release()`, for the tests about an
 * answer that is slow to come back.
 */
class HoldingRepository extends FakeRecipeRepository {
  private gate: Promise<void> | null = null;
  private opener: (() => void) | null = null;

  hold(): void {
    this.gate = new Promise<void>((resolve) => (this.opener = resolve));
  }

  release(): void {
    this.opener?.();
  }

  override async query(query: LibraryQuery): Promise<LibraryPage> {
    const gate = this.gate;
    this.gate = null;
    if (gate) await gate;
    return super.query(query);
  }
}

describe('RecipeStore', () => {
  let store: RecipeStore;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    store = TestBed.inject(RecipeStore);
    // Walks every page, so every recipe is in the store's cache.
    await allResults(store);
    await store.loadSummary();
  });

  afterEach(() => localStorage.clear());

  it('returns every recipe with no filter applied', async () => {
    expect((await allResults(store)).length).toBe(Recipes.length);
    expect(store.total()).toBe(Recipes.length);
  });

  it('groups tags into facets for the filter controls', () => {
    const ids = store.facets().map((f) => f.id);
    expect(ids).toContain('meal');
    expect(ids).toContain('cuisine');
    expect(ids).toContain('protein');
  });

  it('derives tags from the data rather than a hardcoded list', () => {
    const tags = store.tags();
    // Real tags off the 14 recipes; the handoff's illustrative set is absent.
    expect(tags).toContain('pasta');
    expect(tags).toContain('italian');
    expect(tags).not.toContain('sheet pan');
    expect(tags).toEqual([...tags].sort());
    expect(new Set(tags).size).toBe(tags.length);
  });

  it('matches on title', async () => {
    store.setQuery('spaghetti');
    expect(await allSlugs(store)).toContain('grandmas-spaghetti');
  });

  it('matches on an ingredient name, which is the point of the feature', async () => {
    store.setQuery('feta');
    const results = await allResults(store);
    expect(results.map((r) => r.slug)).toContain('spicy-shrimp-pasta-in-tomato-cream-sauce');
    // The word appears in no title and no tag, so only the ingredient match
    // could have found it.
    expect(results.every((r) => !r.title.toLowerCase().includes('feta'))).toBe(true);
  });

  it('matches on a tag', async () => {
    store.setQuery('dessert');
    expect(await allSlugs(store)).toContain('vanilla-crème-brûlée');
  });

  it('is case and whitespace insensitive', async () => {
    store.setQuery('  SPAGHETTI  ');
    expect(await allSlugs(store)).toContain('grandmas-spaghetti');
  });

  it('returns nothing for a query that matches nothing', async () => {
    store.setQuery('zzzzz-not-a-food');
    expect(await allResults(store)).toEqual([]);
    expect(store.total()).toBe(0);
  });

  it('filters by a selected tag', async () => {
    store.toggleTag('dessert');
    const results = await allResults(store);
    expect(results.every((r) => r.tags.includes('dessert'))).toBe(true);
    expect(results.length).toBeGreaterThan(0);
  });

  it('widens when two tags in the same facet are selected', async () => {
    store.toggleTag('dessert');
    const desserts = (await allResults(store)).length;
    store.toggleTag('breakfast');
    const either = await allResults(store);
    // Same facet, so this is dessert OR breakfast — never fewer results.
    expect(either.length).toBeGreaterThan(desserts);
    expect(either.every((r) => r.tags.includes('dessert') || r.tags.includes('breakfast'))).toBe(true);
  });

  it('narrows when tags from different facets are selected', async () => {
    store.toggleTag('dinner');
    const dinners = (await allResults(store)).length;
    store.toggleTag('italian');
    const both = await allResults(store);
    expect(both.length).toBeLessThan(dinners);
    expect(both.every((r) => r.tags.includes('dinner') && r.tags.includes('italian'))).toBe(true);
  });

  it('untoggles a tag', async () => {
    store.toggleTag('dessert');
    store.toggleTag('dessert');
    expect(store.selectedCount()).toBe(0);
    expect((await allResults(store)).length).toBe(Recipes.length);
  });

  it('clears one facet without disturbing the others', () => {
    store.toggleTag('dinner');
    store.toggleTag('italian');
    const cuisine = store.facets().find((f) => f.id === 'cuisine')!;
    store.clearFacet(cuisine);
    expect(store.isTagSelected('italian')).toBe(false);
    expect(store.isTagSelected('dinner')).toBe(true);
  });

  it('counts what is selected inside a facet, for its badge', () => {
    const meal = store.facets().find((f) => f.id === 'meal')!;
    expect(store.facetCount(meal)).toBe(0);
    store.toggleTag('dinner');
    store.toggleTag('lunch');
    store.toggleTag('italian');
    // The italian selection belongs to another facet and must not be counted.
    expect(store.facetCount(meal)).toBe(2);
  });

  it('filters by a gap, which is derived rather than tagged', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(GAP_FIXTURES))],
    });
    const gapped = TestBed.inject(RecipeStore);
    await gapped.loadSummary();
    const gaps = gapped.facets().find((f) => f.id === 'gaps')!;
    expect(gaps.kind).toBe('gap');

    gapped.toggleOption(gaps, 'method');
    expect(await allSlugs(gapped)).toEqual(['no-method']);
  });

  it('widens within the gap facet, as the tag facets do', async () => {
    const gaps = store.facets().find((f) => f.id === 'gaps')!;
    store.toggleOption(gaps, 'method');
    const method = (await allResults(store)).length;
    store.toggleOption(gaps, 'photo');
    // method OR photo, so never fewer.
    expect((await allResults(store)).length).toBeGreaterThan(method);
  });

  it('narrows a gap against a tag, since they are different facets', async () => {
    const gaps = store.facets().find((f) => f.id === 'gaps')!;
    store.toggleOption(gaps, 'photo');
    const photoless = (await allResults(store)).length;
    store.toggleTag('dinner');
    const both = await allResults(store);
    expect(both.length).toBeLessThan(photoless);
    for (const r of both) {
      expect(r.tags).toContain('dinner');
      expect(r.photo).toBeFalsy();
    }
  });

  it('counts each gap for the option labels', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(GAP_FIXTURES))],
    });
    const gapped = TestBed.inject(RecipeStore);
    expect(gapped.gapCounts()).toEqual({ method: 0, steps: 0, photo: 0 });
    await gapped.loadSummary();
    expect(gapped.gapCounts()).toEqual({ method: 1, steps: 1, photo: 1 });
  });

  it('clears the gap facet without disturbing the tag facets', () => {
    const gaps = store.facets().find((f) => f.id === 'gaps')!;
    store.toggleTag('dinner');
    store.toggleOption(gaps, 'photo');
    store.clearFacet(gaps);
    expect(store.isOptionSelected(gaps, 'photo')).toBe(false);
    expect(store.isTagSelected('dinner')).toBe(true);
  });

  it('counts gap selections toward the total, so Clear all shows up', () => {
    const gaps = store.facets().find((f) => f.id === 'gaps')!;
    store.toggleOption(gaps, 'photo');
    expect(store.selectedCount()).toBe(1);
    store.reset();
    expect(store.selectedCount()).toBe(0);
  });

  it('combines a tag filter with a query', async () => {
    store.toggleTag('dinner');
    store.setQuery('chicken');
    const results = await allResults(store);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.tags).toContain('dinner');
    }
  });

  it('sends the selection grouped by facet: OR within a facet, AND across facets', () => {
    store.toggleTag('dinner');
    store.toggleTag('lunch');
    store.toggleTag('italian');
    const groups = store.filters().tagGroups.map((g) => [...g].sort());
    expect(groups).toContain(['dinner', 'lunch']);
    expect(groups).toContain(['italian']);
    expect(groups.length).toBe(2);
  });

  it('finds a recipe by slug, and nothing for an unknown one', () => {
    expect(store.bySlug('grandmas-chili')?.title).toBe("Grandma's Chili");
    expect(store.bySlug('no-such-recipe')).toBeUndefined();
  });

  it('resets search and filter together', () => {
    store.setQuery('x');
    store.toggleTag('dinner');
    store.toggleFavsOnly();
    store.reset();
    expect(store.query()).toBe('');
    expect(store.selectedCount()).toBe(0);
    expect(store.favsOnly()).toBe(false);
  });

  it('title-cases tags for display', () => {
    expect(tagLabel('ground beef')).toBe('Ground Beef');
    expect(tagLabel('pasta')).toBe('Pasta');
  });
});

describe('RecipeStore lifecycle and writes', () => {
  function setup(fake = new FakeRecipeRepository()): RecipeStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    return TestBed.inject(RecipeStore);
  }

  it('is loading until the first answer, then ready', async () => {
    const fresh = setup();
    expect(fresh.status()).toBe('loading');
    expect(fresh.pageResults()).toEqual([]);
    await fresh.whenLoaded();
    expect(fresh.status()).toBe('ready');
    expect(fresh.total()).toBe(Recipes.length);
    expect(fresh.pageResults().length).toBe(PAGE_SIZE);
  });

  it('asks for nothing until something wants the library', async () => {
    const fake = new FakeRecipeRepository();
    setup(fake);
    TestBed.tick();
    await settle();
    expect(fake.calls.query).toBe(0);
    expect(fake.calls.summary).toBe(0);
  });

  it('ends in error when the first answer fails, and recovers on a retry', async () => {
    const fake = new FakeRecipeRepository();
    fake.failNext(new Error('down'));
    const fresh = setup(fake);
    await fresh.whenLoaded();
    expect(fresh.status()).toBe('error');
    expect(fresh.pageResults()).toEqual([]);

    await fresh.load();
    expect(fresh.status()).toBe('ready');
    expect(fresh.total()).toBe(Recipes.length);
  });

  it('shares one request between callers waiting on the same question', async () => {
    const fake = new FakeRecipeRepository();
    const fresh = setup(fake);
    await Promise.all([fresh.whenLoaded(), fresh.whenLoaded()]);
    await fresh.whenLoaded();
    expect(fake.calls.query).toBe(1);
  });

  it('asks again on a retry even when the question has not changed', async () => {
    const fake = new FakeRecipeRepository();
    const fresh = setup(fake);
    await fresh.whenLoaded();
    await fresh.load();
    expect(fake.calls.query).toBe(2);
  });

  it('mirrors the repository writable flag', () => {
    expect(setup().writable).toBe(true);
  });

  it('adds a recipe and keeps it', async () => {
    const store = setup();
    const slug = await store.add(fixture('weeknight-dal', { title: 'Weeknight Dal' }));
    expect(slug).toBe('weeknight-dal');
    expect(store.bySlug('weeknight-dal')?.title).toBe('Weeknight Dal');
    expect((await allResults(store)).length).toBe(Recipes.length + 1);
  });

  it('files a taken slug under the next free one, as the API does, and keeps both', async () => {
    const store = setup();
    await allResults(store);
    const slug = await store.add(fixture('grandmas-chili', { title: 'My Chili' }));
    expect(slug).toBe('grandmas-chili-2');
    expect(store.bySlug('grandmas-chili')?.title).toBe("Grandma's Chili");
    expect(store.bySlug('grandmas-chili-2')?.title).toBe('My Chili');
  });

  it('rejects an add the server refuses, leaving everything untouched', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    const before = await allSlugs(store);

    const error = conflict();
    fake.failNext(error);
    await expectAsync(store.add(fixture('weeknight-dal'))).toBeRejectedWith(error);
    // No retry under another suffix: the cache and the server both stay as they were.
    expect(store.bySlug('weeknight-dal')).toBeUndefined();
    expect(store.bySlug('weeknight-dal-2')).toBeUndefined();
    expect(fake.stored().length).toBe(Recipes.length);
    expect(await allSlugs(store)).toEqual(before);
  });

  it('removes a recipe', async () => {
    const store = setup();
    await allResults(store);
    expect(await store.remove('grandmas-chili')).toBe(true);
    expect(store.bySlug('grandmas-chili')).toBeUndefined();
    expect(await allSlugs(store)).not.toContain('grandmas-chili');
  });

  it('reports false when removing a slug that is not there', async () => {
    const store = setup();
    expect(await store.remove('no-such-recipe')).toBe(false);
  });

  it('leaves everything untouched when a remove is rejected', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    const before = await allSlugs(store);
    const chili = store.bySlug('grandmas-chili');
    fake.failNext(new Error('x'));
    await expectAsync(store.remove('grandmas-chili')).toBeRejected();
    expect(store.bySlug('grandmas-chili')).toBe(chili);
    expect(await allSlugs(store)).toEqual(before);
  });

  it('updates a recipe in place', async () => {
    const store = setup();
    await allResults(store);
    const existing = store.bySlug('grandmas-chili')!;
    expect(await store.update({ ...existing, title: 'Chili, Revised' })).toBe(true);
    expect(store.bySlug('grandmas-chili')?.title).toBe('Chili, Revised');
    // A slug the store has never had is not sent at all.
    expect(await store.update({ ...existing, slug: 'ghost' })).toBe(false);
  });

  it('leaves the recipe untouched when an update is rejected', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await allResults(store);
    const existing = store.bySlug('grandmas-chili')!;
    fake.failNext(new Error('x'));
    await expectAsync(store.update({ ...existing, cooked: 99 })).toBeRejected();
    expect(store.bySlug('grandmas-chili')).toBe(existing);
  });

  describe('archiving', () => {
    it('hides an archived recipe from every public read', async () => {
      const seed = [
        fixture('kept', { title: 'Kept', tags: ['dinner'], cookbooks: ['c1'] }),
        { ...fixture('gone', { title: 'Gone', tags: ['rareTag'], cookbooks: ['c1'] }), archived: true },
      ];
      const store = setup(new FakeRecipeRepository(seed));
      expect(await allSlugs(store)).toEqual(['kept']);
      expect(store.bySlug('gone')).toBeUndefined();
      // Opened by slug, it is not there either, though the writable API sends it.
      expect(await store.open('gone')).toBeNull();
      expect(store.bySlug('gone')).toBeUndefined();
      expect((await store.inCookbook('c1')).map((r) => r.slug)).toEqual(['kept']);
      await store.loadSummary();
      expect(store.tags()).not.toContain('raretag');
      expect(store.facets().flatMap((f) => f.options)).not.toContain('raretag');
      expect(store.countIn('c1')).toBe(1);
    });

    it('suffixes a new slug that belongs to an archived recipe', async () => {
      const seed = [{ ...fixture('soup', { title: 'Soup' }), archived: true }];
      const store = setup(new FakeRecipeRepository(seed));
      expect(await store.add(fixture('soup', { title: 'Soup' }))).toBe('soup-2');
    });

    it('sends archived: true and drops the recipe from view', async () => {
      const fake = new FakeRecipeRepository();
      const store = setup(fake);
      await allResults(store);
      const updateSpy = spyOn(fake, 'update').and.callThrough();
      expect(await store.archive('grandmas-chili')).toBe(true);
      expect(updateSpy.calls.mostRecent().args[0].archived).toBe(true);
      expect(store.bySlug('grandmas-chili')).toBeUndefined();
      expect(await allSlugs(store)).not.toContain('grandmas-chili');
    });

    it('drops an archived recipe from the page on screen at once', async () => {
      const store = setup();
      await store.whenLoaded();
      const first = store.pageResults()[0].slug;
      await store.archive(first);
      // Before the page is asked for again.
      expect(store.pageResults().map((r) => r.slug)).not.toContain(first);
    });

    it('returns false for an unknown slug', async () => {
      const store = setup();
      expect(await store.archive('no-such-recipe')).toBe(false);
    });

    it('leaves the recipe untouched when an archive is rejected', async () => {
      const fake = new FakeRecipeRepository();
      const store = setup(fake);
      await allResults(store);
      const chili = store.bySlug('grandmas-chili');
      fake.failNext(new Error('x'));
      await expectAsync(store.archive('grandmas-chili')).toBeRejected();
      expect(store.bySlug('grandmas-chili')).toBe(chili);
    });
  });

  it('keeps the facets in step with an added recipe, since a write makes the summary stale', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.loadSummary();
    await store.add(fixture('smoked-ribs', { title: 'Smoked Ribs', tags: ['smoky', 'dinner'] }));
    // Tags come from the API's summary, so a new tag has to reach the filter
    // controls once it is asked for again. It is not in any defined group, so
    // it belongs to the catch-all.
    await store.loadSummary();
    expect(fake.calls.summary).toBe(2);
    expect(store.tags()).toContain('smoky');
    expect(store.facets().find((f) => f.id === 'other')?.options).toContain('smoky');
  });

  it('keeps one summary while nothing has changed', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await Promise.all([store.loadSummary(), store.loadSummary()]);
    await store.loadSummary();
    expect(fake.calls.summary).toBe(1);
    await store.loadSummary(true);
    expect(fake.calls.summary).toBe(2);
  });

  it('asks again for a summary a write made stale while it was on its way', async () => {
    /** Answers as things stood when asked, but only once `open()` is called. */
    class LateSummary extends FakeRecipeRepository {
      private gate: Promise<void> | null = null;
      open: () => void = () => undefined;
      hold(): void {
        this.gate = new Promise<void>((resolve) => (this.open = resolve));
      }
      override async summary(): Promise<LibrarySummary> {
        const gate = this.gate;
        this.gate = null;
        const answer = await super.summary();
        if (gate) await gate;
        return answer;
      }
    }
    const fake = new LateSummary();
    const store = setup(fake);
    fake.hold();
    const first = store.loadSummary();
    await store.add(fixture('smoked-ribs', { title: 'Smoked Ribs', tags: ['smoky'] }));
    const again = store.loadSummary();
    fake.open();
    await first;
    expect(store.tags()).not.toContain('smoky');
    await again;
    expect(fake.calls.summary).toBe(2);
    expect(store.tags()).toContain('smoky');
  });

  it('keeps the last summary when a refresh fails', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.loadSummary();
    fake.failNext(new Error('down'));
    expect(await store.loadSummary(true)).toBeNull();
    expect(store.summaryStatus()).toBe('ready');
    expect(store.tags().length).toBeGreaterThan(0);
  });

  it('says the summary failed when there never was one', async () => {
    const fake = new FakeRecipeRepository();
    fake.failNext(new Error('down'));
    const store = setup(fake);
    expect(store.summaryStatus()).toBe('loading');
    expect(await store.loadSummary()).toBeNull();
    expect(store.summaryStatus()).toBe('error');
  });
});

describe('RecipeStore notes', () => {
  function setup(fake = new FakeRecipeRepository()): RecipeStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    return TestBed.inject(RecipeStore);
  }
  const SLUG = Recipes[0].slug;

  it('appends and replaces the record', async () => {
    const store = setup();
    await store.open(SLUG);
    const before = store.bySlug(SLUG)!.notes.length;
    expect(await store.addNote(SLUG, '  less salt  ')).toBeTrue();
    const notes = store.bySlug(SLUG)!.notes;
    expect(notes.length).toBe(before + 1);
    expect(notes.at(-1)).toBe('less salt');
  });

  it('ignores a blank note', async () => {
    const fake = new FakeRecipeRepository();
    const spy = spyOn(fake, 'addNote').and.callThrough();
    const store = setup(fake);
    await store.open(SLUG);
    expect(await store.addNote(SLUG, '   ')).toBeFalse();
    expect(spy).not.toHaveBeenCalled();
  });

  it('is false when the recipe is gone', async () => {
    const store = setup();
    await store.open('nope');
    expect(await store.addNote('nope', 'x')).toBeFalse();
  });

  it('locks the device on 403 and rethrows', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.open(SLUG);
    const lock = spyOn(TestBed.inject(DeviceStore), 'lock');
    const error = { status: 403 };
    fake.failNext(error);
    await expectAsync(store.addNote(SLUG, 'x')).toBeRejectedWith(error);
    expect(lock).toHaveBeenCalled();
  });

  it('records the lockout wait on 429 and rethrows', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.open(SLUG);
    const record = spyOn(TestBed.inject(DeviceStore), 'recordLockout');
    const error = { status: 429 };
    fake.failNext(error);
    await expectAsync(store.addNote(SLUG, 'x')).toBeRejectedWith(error);
    expect(record).toHaveBeenCalledWith(error);
  });
});

describe('RecipeStore markCooked', () => {
  function setup(fake = new FakeRecipeRepository()): RecipeStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    return TestBed.inject(RecipeStore);
  }
  const SLUG = Recipes[0].slug;

  it('replaces the record with the server copy', async () => {
    const store = setup();
    await store.open(SLUG);
    const before = store.bySlug(SLUG)!.cooked;
    expect(await store.markCooked(SLUG)).toBeTrue();
    expect(store.bySlug(SLUG)!.cooked).toBe(before + 1);
    expect(store.bySlug(SLUG)!.lastCooked).toBeTruthy();
  });

  it('is false when the recipe is gone', async () => {
    const store = setup();
    expect(await store.markCooked('nope')).toBeFalse();
  });

  it('locks the device on 403 and rethrows', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.open(SLUG);
    const lock = spyOn(TestBed.inject(DeviceStore), 'lock');
    const error = { status: 403 };
    fake.failNext(error);
    await expectAsync(store.markCooked(SLUG)).toBeRejectedWith(error);
    expect(lock).toHaveBeenCalled();
  });

  it('records the lockout wait on 429 and rethrows', async () => {
    const fake = new FakeRecipeRepository();
    const store = setup(fake);
    await store.open(SLUG);
    const record = spyOn(TestBed.inject(DeviceStore), 'recordLockout');
    const error = { status: 429 };
    fake.failNext(error);
    await expectAsync(store.markCooked(SLUG)).toBeRejectedWith(error);
    expect(record).toHaveBeenCalledWith(error);
  });
});

describe('RecipeStore favorites', () => {
  function setup(fake: FakeRecipeRepository): RecipeStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    return TestBed.inject(RecipeStore);
  }

  it('toggles favorite through the repository', async () => {
    const fake = new FakeRecipeRepository([fixture('a'), fixture('b', { favorite: true })]);
    const spy = spyOn(fake, 'setFavorite').and.callThrough();
    const store = setup(fake);
    await allResults(store);
    await store.loadSummary();
    expect(store.isFav('a')).toBeFalse();
    expect(store.favCount()).toBe(1);

    expect(await store.toggleFav('a')).toBeTrue();
    expect(spy).toHaveBeenCalledWith('a', true);
    expect(store.isFav('a')).toBeTrue();
    await store.loadSummary();
    expect(store.favCount()).toBe(2);

    expect(await store.toggleFav('b')).toBeTrue();
    expect(spy).toHaveBeenCalledWith('b', false);
    expect(store.isFav('b')).toBeFalse();
  });

  it('shows a new star on the page at once', async () => {
    const store = setup(new FakeRecipeRepository([fixture('a'), fixture('b')]));
    await store.whenLoaded();
    await store.setFavorite('a', true);
    // Before the page is asked for again.
    expect(store.pageResults().find((r) => r.slug === 'a')?.favorite).toBeTrue();
  });

  it('filters favsOnly by the server flag', async () => {
    const store = setup(
      new FakeRecipeRepository([fixture('a', { favorite: true }), fixture('b'), fixture('c', { favorite: false })]),
    );
    await allResults(store);
    store.toggleFavsOnly();
    expect(await allSlugs(store)).toEqual(['a']);
    await store.setFavorite('b', true);
    expect(await allSlugs(store)).toEqual(['a', 'b']);
  });

  it('is false for an unknown slug, with no request', async () => {
    const fake = new FakeRecipeRepository([fixture('a')]);
    const spy = spyOn(fake, 'setFavorite').and.callThrough();
    const store = setup(fake);
    await allResults(store);
    expect(await store.toggleFav('nope')).toBeFalse();
    expect(spy).not.toHaveBeenCalled();
  });

  it('locks the device on 403, rethrows and leaves the flag alone', async () => {
    const fake = new FakeRecipeRepository([fixture('a')]);
    const store = setup(fake);
    await allResults(store);
    const lock = spyOn(TestBed.inject(DeviceStore), 'lock');
    const error = { status: 403 };
    fake.failNext(error);
    await expectAsync(store.toggleFav('a')).toBeRejectedWith(error);
    expect(lock).toHaveBeenCalled();
    expect(store.isFav('a')).toBeFalse();
  });
});

describe('RecipeStore cookbook membership', () => {
  let store: RecipeStore;
  let fake: FakeRecipeRepository;

  beforeEach(async () => {
    localStorage.clear();
    fake = new FakeRecipeRepository();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    store = TestBed.inject(RecipeStore);
    await allResults(store);
  });

  afterEach(() => localStorage.clear());

  it('starts with every seeded recipe in the default cookbook', async () => {
    expect((await store.inCookbook(DEFAULT_COOKBOOK_ID)).length).toBe(Recipes.length);
    await store.loadSummary();
    expect(store.countIn(DEFAULT_COOKBOOK_ID)).toBe(Recipes.length);
  });

  it('starts a newly drafted recipe unfiled rather than guessing a cookbook', () => {
    // The create screen does not offer a cookbook yet, so a draft must not be
    // filed into one behind the user's back. Pinned here because that screen has
    // no spec of its own, and it builds this literal in two places.
    expect(RecipeTemplate.cookbooks).toEqual([]);
  });

  it('files a recipe into an additional cookbook, keeping the one it had', async () => {
    expect(await store.addToCookbook('grandmas-chili', 'grandmas')).toBe(true);
    expect(store.bySlug('grandmas-chili')?.cookbooks).toEqual([DEFAULT_COOKBOOK_ID, 'grandmas']);
  });

  it('files the same recipe into two cookbooks at once', async () => {
    await store.addToCookbook('grandmas-chili', 'grandmas');
    await store.addToCookbook('grandmas-chili', 'bobs');
    expect((await store.inCookbook('grandmas')).map((r) => r.slug)).toContain('grandmas-chili');
    expect((await store.inCookbook('bobs')).map((r) => r.slug)).toContain('grandmas-chili');
  });

  it('ignores a second filing into the same cookbook', async () => {
    await store.addToCookbook('grandmas-chili', 'grandmas');
    expect(await store.addToCookbook('grandmas-chili', 'grandmas')).toBe(false);
    // Without the guard the id would appear twice, and every count derived from
    // membership would double for this recipe.
    expect(store.bySlug('grandmas-chili')?.cookbooks).toEqual([DEFAULT_COOKBOOK_ID, 'grandmas']);
  });

  it('reports false when filing a slug that is not there', async () => {
    expect(await store.addToCookbook('no-such-recipe', 'grandmas')).toBe(false);
  });

  it('leaves the recipe unchanged when filing it is rejected', async () => {
    const before = store.bySlug('grandmas-chili');
    fake.failNext(new Error('x'));
    await expectAsync(store.addToCookbook('grandmas-chili', 'grandmas')).toBeRejected();
    expect(store.bySlug('grandmas-chili')).toBe(before);
    expect(store.bySlug('grandmas-chili')?.cookbooks).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('unfiles a recipe without deleting it', async () => {
    expect(await store.removeFromCookbook('grandmas-chili', DEFAULT_COOKBOOK_ID)).toBe(true);
    expect(store.bySlug('grandmas-chili')?.cookbooks).toEqual([]);
    // The point of allowing zero cookbooks: the recipe is still yours.
    expect(store.bySlug('grandmas-chili')).toBeDefined();
    expect(await allSlugs(store)).toContain('grandmas-chili');
  });

  it('reports false when unfiling from a cookbook it was never in', async () => {
    expect(await store.removeFromCookbook('grandmas-chili', 'grandmas')).toBe(false);
  });
});

describe('CookbookStore', () => {
  let cookbooks: CookbookStore;
  let recipes: RecipeStore;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(), provideFakeCookbooks()],
    });
    cookbooks = TestBed.inject(CookbookStore);
    recipes = TestBed.inject(RecipeStore);
    await cookbooks.whenLoaded();
    await allResults(recipes);
  });

  afterEach(() => localStorage.clear());

  it('starts with the seeded cookbook', () => {
    expect(cookbooks.cookbooks().map((c) => c.id)).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('is loading until the repository answers, then ready', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(), provideFakeCookbooks()],
    });
    const fresh = TestBed.inject(CookbookStore);
    expect(fresh.status()).toBe('loading');
    expect(fresh.cookbooks()).toEqual([]);
    await fresh.whenLoaded();
    expect(fresh.status()).toBe('ready');
  });

  it('ends in error when the first load fails, and recovers on a retry', async () => {
    const fake = new FakeCookbookRepository();
    fake.failNext(new Error('down'));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(), provideFakeCookbooks(fake)],
    });
    const fresh = TestBed.inject(CookbookStore);
    await fresh.whenLoaded();
    expect(fresh.status()).toBe('error');
    expect(fresh.cookbooks()).toEqual([]);

    await fresh.load();
    expect(fresh.status()).toBe('ready');
    expect(fresh.cookbooks().map((c) => c.id)).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('shares one load between callers while it is in flight', async () => {
    const fake = new FakeCookbookRepository();
    const list = spyOn(fake, 'list').and.callThrough();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(), provideFakeCookbooks(fake)],
    });
    const fresh = TestBed.inject(CookbookStore);
    // The constructor has already started the first load.
    const a = fresh.load();
    const b = fresh.load();
    expect(b).toBe(a);
    await a;
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('mirrors the repository writable flag', () => {
    expect(cookbooks.writable).toBe(true);
  });

  it('finds a cookbook by id', () => {
    expect(cookbooks.byId(DEFAULT_COOKBOOK_ID)?.name).toBe("All Cookbooks");
    expect(cookbooks.byId('nope')).toBeUndefined();
  });

  it('adds a cookbook', async () => {
    expect(await cookbooks.add({ id: 'grandmas', name: "Grandma's Cookbook" })).toBe('grandmas');
    expect(cookbooks.byId('grandmas')?.name).toBe("Grandma's Cookbook");
  });

  it('suffixes an id that is already taken, and keeps both', async () => {
    const id = await cookbooks.add({ id: DEFAULT_COOKBOOK_ID, name: 'A Clash' });
    expect(id).toBe(`${DEFAULT_COOKBOOK_ID}-2`);
    expect(cookbooks.byId(DEFAULT_COOKBOOK_ID)?.name).toBe("All Cookbooks");
    expect(cookbooks.byId(`${DEFAULT_COOKBOOK_ID}-2`)?.name).toBe('A Clash');
  });

  it('leaves the list untouched when an add is rejected', async () => {
    const fake = new FakeCookbookRepository();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(), provideFakeCookbooks(fake)],
    });
    const store = TestBed.inject(CookbookStore);
    await store.whenLoaded();
    const before = store.cookbooks();

    fake.failNext(new Error('x'));
    await expectAsync(store.add({ id: 'grandmas', name: 'G' })).toBeRejected();
    expect(store.cookbooks()).toBe(before);
  });

  it('renames a cookbook', async () => {
    expect(await cookbooks.rename(DEFAULT_COOKBOOK_ID, "Sam's Recipes")).toBe(true);
    expect(cookbooks.byId(DEFAULT_COOKBOOK_ID)?.name).toBe("Sam's Recipes");
    expect(await cookbooks.rename('nope', 'Ghost')).toBe(false);
  });

  it('counts the recipes filed in a cookbook, once the summary is in', async () => {
    expect(cookbooks.countIn(DEFAULT_COOKBOOK_ID)).toBe(0);
    await recipes.loadSummary();
    expect(cookbooks.countIn(DEFAULT_COOKBOOK_ID)).toBe(72);
    expect(cookbooks.countIn('grandmas')).toBe(0);
  });

  it('counts a recipe filed into a new cookbook once the summary is asked again', async () => {
    await recipes.loadSummary();
    await cookbooks.add({ id: 'grandmas', name: "Grandma's Cookbook" });
    await recipes.addToCookbook('grandmas-chili', 'grandmas');
    await recipes.loadSummary();
    expect(cookbooks.countIn('grandmas')).toBe(1);
    expect((await recipes.inCookbook('grandmas')).map((r) => r.slug)).toEqual(['grandmas-chili']);
  });

  it('removes a cookbook without touching any recipe', async () => {
    await cookbooks.add({ id: 'grandmas', name: "Grandma's Cookbook" });
    await recipes.addToCookbook('grandmas-chili', 'grandmas');
    const before = (await allResults(recipes)).map((r) => [...r.cookbooks]);

    expect(await cookbooks.remove('grandmas')).toBe(true);
    expect(cookbooks.byId('grandmas')).toBeUndefined();
    // Spec §4: readers skip dangling ids, so the recipes keep theirs.
    expect((await allResults(recipes)).map((r) => [...r.cookbooks])).toEqual(before);
    expect(recipes.bySlug('grandmas-chili')?.cookbooks).toContain('grandmas');
  });

  it('reports false when removing an id that is not there', async () => {
    expect(await cookbooks.remove('nope')).toBe(false);
  });

  it("counts a deleted cookbook's only recipes as unfiled", async () => {
    await cookbooks.add({ id: 'grandmas', name: "Grandma's Cookbook" });
    await recipes.removeFromCookbook('grandmas-chili', DEFAULT_COOKBOOK_ID);
    await recipes.addToCookbook('grandmas-chili', 'grandmas');
    expect((await recipes.loadSummary())?.unfiled).toBe(0);

    await cookbooks.remove('grandmas');
    // The delete makes the summary stale, so asking again counts it.
    expect((await recipes.loadSummary())?.unfiled).toBe(1);
    expect(recipes.unfiledCount()).toBe(1);
    recipes.selectedCookbooks.set(new Set([NO_COOKBOOK]));
    expect(await allSlugs(recipes)).toEqual(['grandmas-chili']);
  });
});

describe('PrefsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
  });

  afterEach(() => localStorage.clear());

  it('has no legacy favorites when nothing was ever stored', () => {
    expect(TestBed.inject(PrefsStore).legacyFavs()).toBeNull();
  });

  it('returns a stored favorites list, even an emptied one', () => {
    localStorage.setItem('cookbook.favs', JSON.stringify(['grandmas-chili']));
    expect(TestBed.inject(PrefsStore).legacyFavs()).toEqual(['grandmas-chili']);
    localStorage.setItem('cookbook.favs', JSON.stringify([]));
    expect(TestBed.inject(PrefsStore).legacyFavs()).toEqual([]);
  });

  it('clears the legacy favorites list', () => {
    localStorage.setItem('cookbook.favs', JSON.stringify(['grandmas-chili']));
    const prefs = TestBed.inject(PrefsStore);
    prefs.clearLegacyFavs();
    expect(prefs.legacyFavs()).toBeNull();
    expect(localStorage.getItem('cookbook.favs')).toBeNull();
  });

  it('remembers that favorites were migrated', () => {
    const prefs = TestBed.inject(PrefsStore);
    expect(prefs.favsMigrated()).toBeFalse();
    prefs.markFavsMigrated();
    expect(prefs.favsMigrated()).toBeTrue();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    expect(TestBed.inject(PrefsStore).favsMigrated()).toBeTrue();
  });

  it('defaults units to US and remembers a change', () => {
    const prefs = TestBed.inject(PrefsStore);
    expect(prefs.units()).toBe('us');
    prefs.setUnits('metric');
    expect(prefs.units()).toBe('metric');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    expect(TestBed.inject(PrefsStore).units()).toBe('metric');
  });

  describe('the cook-mode ingredients panel', () => {
    it('defaults to open', () => {
      expect(TestBed.inject(PrefsStore).cookIngredientsOpen()).toBe(true);
    });

    it('persists a toggle across a fresh injection', () => {
      TestBed.inject(PrefsStore).toggleCookIngredients();
      expect(TestBed.inject(PrefsStore).cookIngredientsOpen()).toBe(false);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
      expect(TestBed.inject(PrefsStore).cookIngredientsOpen()).toBe(false);
    });

    it('respects a stored false', () => {
      localStorage.setItem('cookbook.cookIngredients', 'false');
      expect(TestBed.inject(PrefsStore).cookIngredientsOpen()).toBe(false);
    });

    it('toggles back to open', () => {
      const prefs = TestBed.inject(PrefsStore);
      prefs.toggleCookIngredients();
      prefs.toggleCookIngredients();
      expect(prefs.cookIngredientsOpen()).toBe(true);
    });
  });
});

describe('ListStore', () => {
  let list: ListStore;
  let recipes: RecipeStore;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    list = TestBed.inject(ListStore);
    recipes = TestBed.inject(RecipeStore);
    await allResults(recipes);
  });

  afterEach(() => localStorage.clear());

  it('starts empty', () => {
    expect(list.cart()).toEqual([]);
    expect(list.groups()).toEqual([]);
    expect(list.totalItems()).toBe(0);
  });

  it('stops counting an archived recipe but keeps its cart entry', async () => {
    list.addRecipe('grandmas-chili');
    expect(list.recipeCount()).toBe(1);
    await recipes.archive('grandmas-chili');
    expect(list.recipeCount()).toBe(0);
    expect(list.totalItems()).toBe(0);
    expect(list.cart()).toEqual(['grandmas-chili']);
  });

  it('adds a recipe and aggregates its ingredients', () => {
    list.addRecipe('grandmas-spaghetti');
    const expected = recipes.bySlug('grandmas-spaghetti')!.ingredients.length;
    expect(list.totalItems()).toBe(expected);
  });

  it('does not add the same recipe twice', () => {
    list.addRecipe('grandmas-spaghetti');
    list.addRecipe('grandmas-spaghetti');
    expect(list.cart().length).toBe(1);
  });

  it('groups rows by aisle in the display order from the spec', () => {
    list.addRecipe('grandmas-spaghetti');
    list.addRecipe('spicy-shrimp-pasta-in-tomato-cream-sauce');
    const order = list.groups().map((g) => g.aisle);
    expect(order).toEqual([...order].sort(
      (a, b) => ['produce', 'meat', 'seafood', 'dairy', 'pantry'].indexOf(a)
             - ['produce', 'meat', 'seafood', 'dairy', 'pantry'].indexOf(b),
    ));
    expect(list.groups().find((g) => g.aisle === 'seafood')?.label).toBe('Fish counter');
  });

  it('merges a duplicate ingredient from two recipes into one row', () => {
    // Both of grandma's recipes call for hamburger: one row, both sources.
    list.addRecipe('grandmas-spaghetti');
    list.addRecipe('grandmas-chili');
    const meat = list.groups().find((g) => g.aisle === 'meat')!;
    expect(meat.rows.length).toBe(1);
    expect(meat.rows[0].sources.map((s) => s.owner)).toEqual(['grandmas-spaghetti', 'grandmas-chili']);
    expect(meat.rows[0].amount).toBe('½ + 1 lb');
  });

  it('checks off one recipe\'s item without touching the other\'s', () => {
    list.addRecipe('grandmas-spaghetti');
    list.addRecipe('grandmas-chili');
    list.toggleBought('grandmas-spaghetti', 0);

    expect(list.isBought('grandmas-spaghetti', 0)).toBe(true);
    // The bug this guards: keying by ingredient name instead of by recipe, so
    // checking one garlic checked every garlic.
    expect(list.isBought('grandmas-chili', 0)).toBe(false);
  });

  it('unchecks an item', () => {
    list.addRecipe('grandmas-spaghetti');
    list.toggleBought('grandmas-spaghetti', 1);
    list.toggleBought('grandmas-spaghetti', 1);
    expect(list.isBought('grandmas-spaghetti', 1)).toBe(false);
  });

  it('counts what has been bought', () => {
    list.addRecipe('grandmas-spaghetti');
    list.toggleBought('grandmas-spaghetti', 0);
    list.toggleBought('grandmas-spaghetti', 2);
    expect(list.boughtCount()).toBe(2);
  });

  it('unchecks everything at once', () => {
    list.addRecipe('grandmas-spaghetti');
    list.toggleBought('grandmas-spaghetti', 0);
    list.uncheckAll();
    expect(list.boughtCount()).toBe(0);
    expect(list.totalItems()).toBeGreaterThan(0);
  });

  it('removing a recipe drops its rows and its bought marks', () => {
    list.addRecipe('grandmas-spaghetti');
    list.addRecipe('grandmas-chili');
    list.toggleBought('grandmas-spaghetti', 0);
    list.removeRecipe('grandmas-spaghetti');

    expect(list.cart()).toEqual(['grandmas-chili']);
    expect(list.isBought('grandmas-spaghetti', 0)).toBe(false);
    // Re-adding must not resurrect the old check state.
    list.addRecipe('grandmas-spaghetti');
    expect(list.isBought('grandmas-spaghetti', 0)).toBe(false);
  });

  it('toggles a recipe on and off the list', () => {
    list.toggleRecipe('grandmas-chili');
    expect(list.has('grandmas-chili')).toBe(true);
    list.toggleRecipe('grandmas-chili');
    expect(list.has('grandmas-chili')).toBe(false);
  });

  it('ignores a stored slug that no longer matches a recipe', async () => {
    localStorage.setItem('cookbook.cart', JSON.stringify(['deleted-recipe']));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    const fresh = TestBed.inject(ListStore);
    TestBed.tick();
    await settle();
    expect(fresh.cart()).toEqual(['deleted-recipe']);
    expect(() => fresh.groups()).not.toThrow();
    expect(fresh.totalItems()).toBe(0);
  });

  it('loads the recipes on the list by slug, without the library', async () => {
    localStorage.setItem('cookbook.cart', JSON.stringify(['grandmas-chili']));
    TestBed.resetTestingModule();
    const fake = new FakeRecipeRepository();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    const fresh = TestBed.inject(ListStore);
    expect(fresh.totalItems()).toBe(0);
    TestBed.tick();
    await settle();
    expect(fresh.recipeCount()).toBe(1);
    expect(fresh.totalItems()).toBeGreaterThan(0);
    expect(fake.calls.query).toBe(0);

    // A recipe added to the list from a page is already here: no request.
    const getMany = fake.calls.getMany;
    fresh.addRecipe('grandmas-chili');
    TestBed.tick();
    await settle();
    expect(fake.calls.getMany).toBe(getMany);
  });

  it('persists the cart and bought marks across a fresh injection', () => {
    list.addRecipe('grandmas-chili');
    list.toggleBought('grandmas-chili', 1);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    const fresh = TestBed.inject(ListStore);
    expect(fresh.cart()).toEqual(['grandmas-chili']);
    expect(fresh.isBought('grandmas-chili', 1)).toBe(true);
  });

  it('adds a manual item to an Other group', () => {
    expect(list.addExtra('Paper towels')).toBe(true);
    const groups = list.groups();
    const other = groups[groups.length - 1];
    expect(other.aisle).toBe(OTHER_AISLE);
    expect(other.label).toBe('Other');
    const [row] = other.rows;
    const [extra] = list.extras();
    expect(row).toEqual(
      jasmine.objectContaining({
        key: 'extra:' + extra.id,
        name: 'Paper towels',
        amount: '',
        sources: [],
        sourceTitles: [],
        extraId: extra.id,
        bought: false,
      }),
    );
  });

  it('trims and caps a name at 200 characters', () => {
    list.addExtra('  ' + 'x'.repeat(300) + '  ');
    expect(list.extras()[0].name).toBe('x'.repeat(200));
  });

  it('ignores a blank or repeated name', () => {
    expect(list.addExtra('   ')).toBe(false);
    expect(list.addExtra('Paper towels')).toBe(true);
    expect(list.addExtra('paper towels ')).toBe(false);
    expect(list.extras().length).toBe(1);
  });

  it('checks and removes a manual item', () => {
    list.addExtra('Paper towels');
    const row = () => list.groups()[0].rows[0];
    list.toggleRow(row());
    expect(row().bought).toBe(true);
    expect(list.extras()[0].bought).toBe(true);
    list.toggleRow(row());
    expect(row().bought).toBe(false);
    list.removeExtra(list.extras()[0].id);
    expect(list.extras()).toEqual([]);
    expect(list.groups()).toEqual([]);
  });

  it('persists manual items across a fresh injection', () => {
    list.addExtra('Paper towels');
    list.toggleRow(list.groups()[0].rows[0]);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
    const fresh = TestBed.inject(ListStore);
    expect(fresh.extras().map((e) => [e.name, e.bought])).toEqual([['Paper towels', true]]);
  });

  it('counts manual items in the totals and unchecks them with everything else', () => {
    list.addRecipe('grandmas-chili');
    const recipeItems = list.totalItems();
    list.addExtra('Paper towels');
    expect(list.totalItems()).toBe(recipeItems + 1);
    list.toggleRow(list.groups()[list.groups().length - 1].rows[0]);
    expect(list.boughtCount()).toBe(1);
    list.uncheckAll();
    expect(list.boughtCount()).toBe(0);
    expect(list.extras()[0].bought).toBe(false);
    list.clear();
    expect(list.extras()).toEqual([]);
    expect(list.totalItems()).toBe(0);
  });

  it('treats malformed stored extras as empty', () => {
    for (const bad of ['{"a":1}', '[{"id":1}]', '[null]', '"x"']) {
      localStorage.setItem('cookbook.extras', bad);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideFakeRecipes()] });
      expect(TestBed.inject(ListStore).extras()).withContext(bad).toEqual([]);
    }
  });

  it('still adds an item when crypto.randomUUID is unavailable', () => {
    const original = crypto.randomUUID;
    (crypto as { randomUUID?: unknown }).randomUUID = undefined;
    try {
      expect(list.addExtra('Paper towels')).toBe(true);
    } finally {
      crypto.randomUUID = original;
    }
    expect(list.extras()[0].id).toBeTruthy();
  });

  it('scopes the bought key per recipe', () => {
    expect(boughtKey('a-recipe', 3)).toBe('a-recipe:3');
  });
});

describe('RecipeStore embedded components', () => {
  let store: RecipeStore;

  const sauce = fixture('red-sauce', {
    title: 'Red sauce',
    component: true,
    tags: ['sauce'],
    photo: undefined,
    ingredients: [{ qty: 2, unit: 'cup', name: 'tomatoes', aisle: 'produce' }],
  });
  const parent = fixture('lasagna', {
    components: [{ slug: 'red-sauce', label: 'For the sauce' }, { slug: 'gone' }],
  });

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository([parent, sauce]))],
    });
    store = TestBed.inject(RecipeStore);
    await allResults(store);
    await store.loadSummary();
  });

  afterEach(() => localStorage.clear());

  it('includes component recipes in the library, search, tags, facets and counts', async () => {
    expect((await allSlugs(store)).sort()).toEqual(['lasagna', 'red-sauce']);
    store.setQuery('tomatoes');
    expect(await allSlugs(store)).toContain('red-sauce');
    expect(store.tags()).toContain('sauce');
    expect(store.gapCounts()['photo']).toBeGreaterThan(0);
    expect((await store.inCookbook(DEFAULT_COOKBOOK_ID)).map((r) => r.slug)).toContain('red-sauce');
    expect(store.countIn(DEFAULT_COOKBOOK_ID)).toBe(2);
  });

  it('keeps an archived component out of the library and search', async () => {
    await store.archive('red-sauce');
    expect(await allSlugs(store)).toEqual(['lasagna']);
    store.setQuery('tomatoes');
    expect(await allResults(store)).toEqual([]);
  });

  it('still resolves a component by slug', () => {
    expect(store.bySlug('red-sauce')?.title).toBe('Red sauce');
  });

  it('lists a parent\'s components in order, skipping ones that do not resolve', () => {
    const parts = store.componentsOf('lasagna');
    expect(parts.map((p) => p.recipe.slug)).toEqual(['red-sauce']);
    expect(parts[0].label).toBe('For the sauce');
  });

  it('labels a component with its title when no label is given', async () => {
    const bare = fixture('bare', { components: [{ slug: 'red-sauce' }] });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository([bare, sauce]))],
    });
    const s = TestBed.inject(RecipeStore);
    // Opening the parent brings its components with it.
    await s.open('bare');
    expect(s.componentsOf('bare')[0].label).toBe('Red sauce');
  });

  it('answers an empty list for a recipe with no components or an unknown slug', () => {
    expect(store.componentsOf('red-sauce')).toEqual([]);
    expect(store.componentsOf('nope')).toEqual([]);
  });

  it('skips an archived component', async () => {
    await store.archive('red-sauce');
    expect(store.componentsOf('lasagna')).toEqual([]);
  });

  it('still lists a parent whose component slug no longer resolves', async () => {
    expect(await allSlugs(store)).toContain('lasagna');
    expect(store.componentsOf('lasagna').length).toBe(1);
  });

  it('keeps a component in the library once its parent is archived', async () => {
    await store.archive('lasagna');
    expect(await allSlugs(store)).toEqual(['red-sauce']);
    expect(store.bySlug('red-sauce')).toBeDefined();
  });
});

describe('ListStore with embedded components', () => {
  let list: ListStore;

  beforeEach(async () => {
    localStorage.clear();
    const sauce = fixture('red-sauce', {
      title: 'Red sauce',
      component: true,
      ingredients: [{ qty: 2, unit: 'cup', name: 'tomatoes', aisle: 'produce' }],
    });
    const parent = fixture('lasagna', { components: [{ slug: 'red-sauce' }, { slug: 'gone' }] });
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository([parent, sauce]))],
    });
    list = TestBed.inject(ListStore);
    await allResults(TestBed.inject(RecipeStore));
  });

  afterEach(() => localStorage.clear());

  it('includes a parent\'s component ingredients', () => {
    list.addRecipe('lasagna');
    expect(list.totalItems()).toBe(2);
    const produce = list.groups().find((g) => g.aisle === 'produce')!;
    expect(produce.rows[0].name).toBe('tomatoes');
  });

  it('loads a parent\'s components along with it when only the list has it', async () => {
    localStorage.setItem('cookbook.cart', JSON.stringify(['lasagna']));
    TestBed.resetTestingModule();
    const sauce = fixture('red-sauce', {
      component: true,
      ingredients: [{ qty: 2, unit: 'cup', name: 'tomatoes', aisle: 'produce' }],
    });
    TestBed.configureTestingModule({
      providers: [
        provideFakeRecipes(
          new FakeRecipeRepository([fixture('lasagna', { components: [{ slug: 'red-sauce' }] }), sauce]),
        ),
      ],
    });
    const fresh = TestBed.inject(ListStore);
    TestBed.tick();
    await settle();
    expect(fresh.totalItems()).toBe(2);
    expect(fresh.groups().find((g) => g.aisle === 'produce')?.rows[0].name).toBe('tomatoes');
  });

  it('checks off component rows independently and drops their marks with the parent', () => {
    list.addRecipe('lasagna');
    const [source] = list.groups().find((g) => g.aisle === 'produce')!.rows[0].sources;
    list.toggleBought(source.owner, source.index);
    expect(list.boughtCount()).toBe(1);
    list.removeRecipe('lasagna');
    list.addRecipe('lasagna');
    expect(list.boughtCount()).toBe(0);
  });
});

describe('ListStore with a component shared by two parents', () => {
  let list: ListStore;
  let recipes: RecipeStore;

  beforeEach(async () => {
    localStorage.clear();
    const sauce = fixture('red-sauce', {
      component: true,
      ingredients: [{ qty: 2, unit: 'cup', name: 'tomatoes', aisle: 'produce' }],
    });
    const a = fixture('lasagna', { components: [{ slug: 'red-sauce' }] });
    const b = fixture('pizza', { components: [{ slug: 'red-sauce' }] });
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository([a, b, sauce]))],
    });
    list = TestBed.inject(ListStore);
    recipes = TestBed.inject(RecipeStore);
    await allResults(recipes);
    list.addRecipe('lasagna');
    list.addRecipe('pizza');
  });

  afterEach(() => localStorage.clear());

  const tomatoes = () =>
    list.groups().find((g) => g.aisle === 'produce')!.rows;

  it('removing one parent keeps the other\'s marks', () => {
    for (const r of tomatoes()) list.toggleRow(r);
    list.removeRecipe('lasagna');
    expect(tomatoes().length).toBe(1);
    expect(tomatoes()[0].bought).toBe(true);
  });

  it('removing an archived parent still clears its component marks', async () => {
    const [first] = tomatoes()[0].sources;
    list.toggleBought(first.owner, first.index);
    await recipes.archive('lasagna');
    list.removeRecipe('lasagna');
    await recipes.update({ ...recipes.bySlug('pizza')! });
    expect(list.boughtCount()).toBe(0);
    expect(list.isBought(first.owner, first.index)).toBe(false);
  });
});

describe('ListStore merging duplicates', () => {
  let list: ListStore;
  let recipes: RecipeStore;

  const onion = (qty: number, unit: string, name = 'onion') => ({
    qty,
    unit,
    name,
    aisle: 'produce' as const,
  });
  const soup = fixture('soup', { title: 'Soup', ingredients: [onion(2, '')] });
  const stew = fixture('stew', { title: 'Stew', ingredients: [onion(1, 'cup', 'onions')] });
  const salsa = fixture('salsa', { title: 'Salsa', ingredients: [onion(1, '', 'onion, minced')] });
  const sauce = fixture('sauce', {
    component: true,
    ingredients: [{ qty: 2, unit: 'cup', name: 'tomatoes', aisle: 'produce' }],
  });
  const a = fixture('a', { title: 'A', ingredients: [], components: [{ slug: 'sauce' }] });
  const b = fixture('b', { title: 'B', ingredients: [], components: [{ slug: 'sauce' }] });

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideFakeRecipes(new FakeRecipeRepository([soup, stew, salsa, sauce, a, b])),
      ],
    });
    list = TestBed.inject(ListStore);
    recipes = TestBed.inject(RecipeStore);
    await allResults(recipes);
  });

  afterEach(() => localStorage.clear());

  const onionRow = () => list.groups().find((g) => g.aisle === 'produce')!.rows[0];

  it('merges a duplicate ingredient from two recipes into one row', () => {
    list.addRecipe('soup');
    list.addRecipe('stew');
    expect(list.totalItems()).toBe(1);
    const row = onionRow();
    expect(row.sourceTitles).toEqual(['Soup', 'Stew']);
    expect(row.amount).toBe('2 + 1 cup');
  });

  it('checks a merged row as one item', () => {
    list.addRecipe('soup');
    list.addRecipe('stew');
    list.toggleRow(onionRow());
    expect(list.isBought('soup', 0)).toBe(true);
    expect(list.isBought('stew', 0)).toBe(true);
    expect(onionRow().bought).toBe(true);
    expect(list.boughtCount()).toBe(1);

    list.toggleRow(onionRow());
    expect(list.isBought('soup', 0)).toBe(false);
    expect(list.isBought('stew', 0)).toBe(false);
  });

  it('unchecks a merged row when a new recipe adds to it', () => {
    list.addRecipe('soup');
    list.addRecipe('stew');
    list.toggleRow(onionRow());
    list.addRecipe('salsa');
    expect(onionRow().sources.length).toBe(3);
    expect(onionRow().bought).toBe(false);
  });

  it('rechecks it when that recipe leaves', () => {
    list.addRecipe('soup');
    list.addRecipe('stew');
    list.toggleRow(onionRow());
    list.addRecipe('salsa');
    list.removeRecipe('salsa');
    expect(onionRow().bought).toBe(true);
  });

  it('merges a component shared by two parents into one row with two sources', () => {
    list.addRecipe('a');
    list.addRecipe('b');
    const rows = list.groups().find((g) => g.aisle === 'produce')!.rows;
    expect(rows.length).toBe(1);
    expect(rows[0].sources.map((s) => s.owner)).toEqual(['a>sauce', 'b>sauce']);
    expect(rows[0].amount).toBe('4 cups');
  });
});


describe('RecipeStore cookbook facet', () => {
  const facet = { id: 'cookbook', label: 'Cookbook', kind: 'cookbook' as const, options: ['a', 'b', 'Bobs'] };
  let store: RecipeStore;

  async function setup(recipes: Recipe[]) {
    localStorage.clear();
    // The cookbooks exist, so none of these counts as filed in no cookbook.
    TestBed.configureTestingModule({
      providers: [
        provideFakeRecipes(new FakeRecipeRepository(recipes)),
        provideFakeCookbooks(
          new FakeCookbookRepository([
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
            { id: 'Bobs', name: 'Bobs' },
          ]),
        ),
      ],
    });
    store = TestBed.inject(RecipeStore);
    await store.whenLoaded();
  }

  afterEach(() => localStorage.clear());

  it('filters by cookbook, OR within the facet', async () => {
    await setup([
      fixture('one', { cookbooks: ['a'] }),
      fixture('two', { cookbooks: ['a'] }),
      fixture('three', { cookbooks: ['b'] }),
    ]);
    store.toggleOption(facet, 'a');
    expect((await allResults(store)).length).toBe(2);
    store.toggleOption(facet, 'b');
    expect((await allResults(store)).length).toBe(3);
    expect(store.facetCount(facet)).toBe(2);
    expect(store.selectedCount()).toBe(2);
    store.clearFacet(facet);
    expect(store.selectedCookbooks().size).toBe(0);
  });

  it('ANDs the cookbook facet with tags', async () => {
    await setup([
      fixture('one', { cookbooks: ['a'], tags: ['dinner'] }),
      fixture('two', { cookbooks: ['a'], tags: ['lunch'] }),
      fixture('three', { cookbooks: ['b'], tags: ['dinner'] }),
    ]);
    store.toggleOption(facet, 'a');
    store.toggleTag('dinner');
    expect(await allSlugs(store)).toEqual(['one']);
    store.reset();
    expect(store.selectedCookbooks().size).toBe(0);
  });

  it('does not lowercase cookbook ids', async () => {
    await setup([fixture('one', { cookbooks: ['Bobs'] }), fixture('two', { cookbooks: ['a'] })]);
    store.toggleOption(facet, 'Bobs');
    expect(store.isOptionSelected(facet, 'Bobs')).toBe(true);
    expect(await allSlugs(store)).toEqual(['one']);
  });
});

describe('RecipeStore surprise', () => {
  let store: RecipeStore;
  let fake: FakeRecipeRepository;

  const seed = [
    fixture('first', { tags: ['soup'] }),
    fixture('sauce', { component: true }),
    fixture('last', { tags: ['pasta'] }),
  ];

  beforeEach(async () => {
    localStorage.clear();
    fake = new FakeRecipeRepository(seed);
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    store = TestBed.inject(RecipeStore);
  });

  afterEach(() => localStorage.clear());

  it('picks from the filtered results', async () => {
    fake.rand = () => 0.99;
    expect((await store.surprise())?.slug).toBe('last');
    fake.rand = () => 0;
    expect((await store.surprise())?.slug).toBe('first');
    store.setQuery('soup');
    fake.rand = () => 0.99;
    expect((await store.surprise())?.slug).toBe('first');
  });

  it('never picks a component', async () => {
    for (const r of [0, 0.4, 0.5, 0.99]) {
      fake.rand = () => r;
      expect((await store.surprise())?.component).toBeFalsy();
    }
  });

  it('returns null when nothing matches', async () => {
    store.setQuery('zzz-no-such-thing');
    expect(await store.surprise()).toBeNull();
  });

  it('keeps the pick, so its page opens without asking again', async () => {
    fake.rand = () => 0;
    const pick = await store.surprise();
    expect(store.bySlug(pick!.slug)).toEqual(pick!);
  });

  it('returns null rather than failing when the API cannot be reached', async () => {
    fake.failNext(new Error('down'));
    expect(await store.surprise()).toBeNull();
  });
});

describe('RecipeStore what can I make', () => {
  let store: RecipeStore;

  const ing = (name: string) => ({ qty: 1, unit: '', name, aisle: 'pantry' as const });
  const seed = [
    fixture('half', { tags: ['dinner'], ingredients: [ing('chicken'), ing('peas'), ing('salt')] }),
    fixture('full', { tags: ['lunch'], ingredients: [ing('chicken breasts'), ing('rice')] }),
    fixture('none', { ingredients: [ing('tofu'), ing('kale')] }),
    fixture('staples', { ingredients: [ing('salt'), ing('water')] }),
    fixture('stew', {
      ingredients: [ing('beef'), ing('carrots')],
      components: [{ slug: 'gravy' }],
    }),
    fixture('gravy', { component: true, ingredients: [ing('rice'), ing('stock')] }),
  ];

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(seed))],
    });
    store = TestBed.inject(RecipeStore);
    store.mode.set('have');
  });

  afterEach(() => localStorage.clear());

  it('defaults to search mode, and reset returns to it', () => {
    store.reset();
    expect(store.mode()).toBe('search');
  });

  it('sends the text as a have list, not a search', () => {
    store.setQuery('chicken, rice');
    expect(store.filters().have).toBe('chicken, rice');
    expect(store.filters().q).toBe('');
    store.mode.set('search');
    expect(store.filters().q).toBe('chicken, rice');
    expect(store.filters().have).toBe('');
  });

  it('ranks by covered share in have mode', async () => {
    store.setQuery('chicken, rice');
    expect(await allSlugs(store)).toEqual(['full', 'half', 'stew']);
    expect(store.coverage().get('half')).toEqual({ covered: 1, total: 2, ratio: 0.5 });
  });

  it('drops recipes with no coverage and all components', async () => {
    store.setQuery('rice; stock');
    const slugs = await allSlugs(store);
    expect(slugs).not.toContain('gravy');
    expect(slugs).not.toContain('none');
    expect(slugs).not.toContain('staples');
  });

  it('still applies facets in have mode', async () => {
    store.setQuery('chicken');
    store.toggleTag('dinner');
    expect(await allSlugs(store)).toEqual(['half']);
  });

  it('counts a parent\'s component ingredients', async () => {
    store.setQuery('rice and stock');
    await store.whenLoaded();
    expect(store.coverage().get('stew')).toEqual({ covered: 2, total: 4, ratio: 0.5 });
  });

  it('searches as usual with nothing listed', async () => {
    store.setQuery('  ');
    expect((await allResults(store)).length).toBe(seed.length);
    expect(store.coverage().size).toBe(0);
  });
});

describe('RecipeStore full writes keep device writes', () => {
  let store: RecipeStore;
  let fake: FakeRecipeRepository;
  const SLUG = 'soup';

  beforeEach(async () => {
    localStorage.clear();
    fake = new FakeRecipeRepository([fixture(SLUG, { notes: ['first', 'second'], cooked: 2 })]);
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    store = TestBed.inject(RecipeStore);
    await allResults(store);
    // A phone writes to the server behind this tab's back: its cache is now stale.
    await fake.addNote(SLUG, 'from the phone');
    await fake.markCooked(SLUG);
    await fake.setFavorite(SLUG, true);
  });

  afterEach(() => localStorage.clear());

  const onServer = async () => (await fake.get(SLUG))!;
  const expectPhoneWritesKept = async (notes = ['first', 'second', 'from the phone']) => {
    const server = await onServer();
    expect(server.notes).toEqual(notes);
    expect(server.cooked).toBe(3);
    expect(server.lastCooked).toBeTruthy();
    expect(server.favorite).toBeTrue();
    // The cache takes the server's answer, so the screen shows them too.
    const cached = store.bySlug(SLUG) ?? (await onServer());
    expect(cached.favorite).toBeTrue();
  };

  it('keeps them through an archive', async () => {
    expect(await store.archive(SLUG)).toBeTrue();
    await expectPhoneWritesKept();
    expect((await onServer()).archived).toBeTrue();
  });

  it('keeps them through filing into a cookbook', async () => {
    expect(await store.addToCookbook(SLUG, 'grandmas')).toBeTrue();
    await expectPhoneWritesKept();
    expect((await onServer()).cookbooks).toEqual([DEFAULT_COOKBOOK_ID, 'grandmas']);
    expect(store.bySlug(SLUG)!.notes).toEqual(['first', 'second', 'from the phone']);
  });

  it('keeps them through unfiling from a cookbook', async () => {
    expect(await store.removeFromCookbook(SLUG, DEFAULT_COOKBOOK_ID)).toBeTrue();
    await expectPhoneWritesKept();
    expect((await onServer()).cookbooks).toEqual([]);
  });

  it('keeps them through an edit built from an older copy, without restoring a deleted note', async () => {
    const base = fixture(SLUG, { notes: ['first', 'second'], cooked: 2 });
    // The editor deleted "first" and changed the title.
    const edited = { ...base, title: 'Better Soup', notes: ['second'] };
    expect(await store.update(edited, base)).toBeTrue();
    await expectPhoneWritesKept(['second', 'from the phone']);
    expect((await onServer()).title).toBe('Better Soup');
  });

  it('still saves, as before, when the fresh copy cannot be fetched', async () => {
    fake.failNextGet(new Error('down'));
    expect(await store.addToCookbook(SLUG, 'grandmas')).toBeTrue();
    expect((await onServer()).cookbooks).toEqual([DEFAULT_COOKBOOK_ID, 'grandmas']);
  });
});

describe('RecipeStore stale sort', () => {
  let store: RecipeStore;

  const seed = [
    fixture('never-b', { title: 'B never' }),
    fixture('recent', { cooked: 2, lastCooked: '2026-10-30T10:00:00.000Z' }),
    fixture('undated', { cooked: 4 }),
    fixture('old', { cooked: 1, lastCooked: '2026-01-05T10:00:00.000Z' }),
    fixture('never-a', { title: 'A never' }),
  ];

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(seed))],
    });
    store = TestBed.inject(RecipeStore);
  });

  afterEach(() => localStorage.clear());

  it('orders cooked-but-undated, then oldest first, then never cooked', async () => {
    store.sort.set('stale');
    expect(await allSlugs(store)).toEqual(['undated', 'old', 'recent', 'never-a', 'never-b']);
  });

  it('keeps library order by default', async () => {
    expect(await allSlugs(store)).toEqual(seed.map((r) => r.slug));
  });

  it('ignores the sort in have mode', async () => {
    store.mode.set('have');
    store.setQuery('water');
    const before = await allSlugs(store);
    store.sort.set('stale');
    expect(await allSlugs(store)).toEqual(before);
  });

  it('ignores the sort in have mode with nothing listed yet', async () => {
    store.mode.set('have');
    store.sort.set('stale');
    expect(await allSlugs(store)).toEqual(seed.map((r) => r.slug));
  });

  it('survives reset', () => {
    store.sort.set('stale');
    store.reset();
    expect(store.sort()).toBe('stale');
  });
});

describe('RecipeStore pages', () => {
  let store: RecipeStore;

  const seed = Array.from({ length: 100 }, (_, i) =>
    fixture(`r${String(i).padStart(3, '0')}`, { tags: [i % 2 ? 'soup' : 'pasta'] }),
  );

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(seed))],
    });
    store = TestBed.inject(RecipeStore);
    await store.whenLoaded();
  });

  afterEach(() => localStorage.clear());

  it('shows the results 48 at a time', async () => {
    expect(store.total()).toBe(100);
    expect(store.pageCount()).toBe(3);
    expect(store.pageResults().length).toBe(48);
    expect(store.pageResults()[0].slug).toBe('r000');
    store.page.set(2);
    await store.whenLoaded();
    expect(store.currentPage()).toBe(2);
    expect(store.pageResults()[0].slug).toBe('r048');
    store.page.set(3);
    await store.whenLoaded();
    expect(store.pageResults().map((r) => r.slug)).toEqual(['r096', 'r097', 'r098', 'r099']);
  });

  it('goes back to the first page when the question changes', () => {
    const changes: (() => void)[] = [
      () => store.setQuery('r0'),
      () => store.toggleTag('soup'),
      () => store.toggleFavsOnly(),
      () => store.sort.set('stale'),
      () => store.mode.set('have'),
      () => store.selectedCookbooks.set(new Set(['sams-cookbook'])),
      () => store.reset(),
    ];
    for (const change of changes) {
      store.page.set(2);
      change();
      expect(store.page()).toBe(1);
    }
  });

  it('stays on its page when a recipe changes, keeping within the pages there are', async () => {
    store.page.set(3);
    await store.whenLoaded();
    await store.add(fixture('r100'));
    await store.whenLoaded();
    expect(store.currentPage()).toBe(3);
    // 101 recipes now, so the last page holds five.
    expect(store.pageResults().length).toBe(5);
    // Past the end, the API answers the last page and says so.
    store.page.set(99);
    await store.whenLoaded();
    expect(store.currentPage()).toBe(3);
    expect(store.pageResults().length).toBe(5);
  });
});

describe('RecipeStore recipes in no cookbook', () => {
  const seed = [
    fixture('filed', { cookbooks: [DEFAULT_COOKBOOK_ID] }),
    fixture('loose', { cookbooks: [] }),
    fixture('orphan', { cookbooks: ['deleted-book'] }),
  ];
  let store: RecipeStore;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => localStorage.clear());

  function setup(...providers: unknown[]): void {
    TestBed.configureTestingModule({
      providers: [provideFakeRecipes(new FakeRecipeRepository(seed)), ...(providers as never[])],
    });
    store = TestBed.inject(RecipeStore);
  }

  it('counts a recipe as unfiled once none of its cookbooks exists, its ids left as they were', async () => {
    setup();
    store.selectedCookbooks.set(new Set([NO_COOKBOOK]));
    expect(await allSlugs(store)).toEqual(['loose', 'orphan']);
    expect(store.bySlug('orphan')?.cookbooks).toEqual(['deleted-book']);
    await store.loadSummary();
    expect(store.unfiledCount()).toBe(2);
  });

  it('chooses the recipes by cookbook, and NO_COOKBOOK alongside one widens it', async () => {
    setup();
    store.selectedCookbooks.set(new Set([DEFAULT_COOKBOOK_ID]));
    expect(await allSlugs(store)).toEqual(['filed']);
    store.selectedCookbooks.set(new Set([DEFAULT_COOKBOOK_ID, NO_COOKBOOK]));
    expect(await allSlugs(store)).toEqual(['filed', 'loose', 'orphan']);
  });

  it('counts a recipe filed in a cookbook that exists as filed, until that cookbook goes', async () => {
    const books = new FakeCookbookRepository([
      { id: DEFAULT_COOKBOOK_ID, name: 'All Cookbooks' },
      { id: 'deleted-book', name: 'Soon Deleted' },
    ]);
    setup(provideFakeCookbooks(books));
    const cookbooks = TestBed.inject(CookbookStore);
    await cookbooks.whenLoaded();
    store.selectedCookbooks.set(new Set([NO_COOKBOOK]));
    expect(await allSlugs(store)).toEqual(['loose']);

    await cookbooks.remove('deleted-book');
    expect(await allSlugs(store)).toEqual(['loose', 'orphan']);
    expect((await store.loadSummary())?.unfiled).toBe(2);
  });
});

describe('RecipeStore opening one recipe', () => {
  let store: RecipeStore;
  let fake: FakeRecipeRepository;

  const sauce = fixture('red-sauce', { title: 'Red sauce', component: true });
  const parent = fixture('lasagna', { components: [{ slug: 'red-sauce' }] });

  beforeEach(() => {
    localStorage.clear();
    fake = new FakeRecipeRepository([parent, sauce, fixture('plain')]);
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    store = TestBed.inject(RecipeStore);
  });

  afterEach(() => localStorage.clear());

  it('loads a recipe and its components, without asking for the library', async () => {
    expect(store.statusOf('lasagna')).toBe('loading');
    expect(store.bySlug('lasagna')).toBeUndefined();
    const opened = await store.open('lasagna');
    expect(opened?.slug).toBe('lasagna');
    expect(store.statusOf('lasagna')).toBe('ready');
    expect(store.bySlug('lasagna')).toEqual(opened!);
    expect(store.componentsOf('lasagna').map((p) => p.recipe.slug)).toEqual(['red-sauce']);
    expect(fake.calls.query).toBe(0);
    expect(fake.calls.summary).toBe(0);
  });

  it('is loading while the request is out', async () => {
    const pending = store.open('plain');
    expect(store.statusOf('plain')).toBe('loading');
    await pending;
    expect(store.statusOf('plain')).toBe('ready');
  });

  it('shares one request between callers opening the same recipe', async () => {
    const [a, b] = await Promise.all([store.open('plain'), store.open('plain')]);
    expect(a).toBe(b);
    expect(fake.calls.get).toBe(1);
  });

  it('does not ask again for a recipe it has, unless forced', async () => {
    await store.open('plain');
    await store.open('plain');
    expect(fake.calls.get).toBe(1);
    await store.open('plain', { force: true });
    expect(fake.calls.get).toBe(2);
  });

  it('asks for a recipe from a page again if its components are missing', async () => {
    store.setQuery('lasagna');
    await store.whenLoaded();
    expect(store.bySlug('lasagna')).toBeDefined();
    expect(store.componentsOf('lasagna')).toEqual([]);
    // Cached by the page and never opened: there is a recipe to show.
    expect(store.statusOf('lasagna')).toBe('ready');
    const pending = store.open('lasagna');
    // Its parts are on their way, so a page waiting on them is still loading.
    expect(store.statusOf('lasagna')).toBe('loading');
    await pending;
    expect(store.statusOf('lasagna')).toBe('ready');
    expect(store.componentsOf('lasagna').map((p) => p.recipe.slug)).toEqual(['red-sauce']);
  });

  it('is an error, not ready, when a recipe from a page cannot fetch its parts', async () => {
    store.setQuery('lasagna');
    await store.whenLoaded();
    fake.failNextGet(new Error('down'));
    expect(await store.open('lasagna')).toBeNull();
    expect(store.statusOf('lasagna')).toBe('error');
    // The page's copy is still there; a forced retry brings the parts.
    expect(store.bySlug('lasagna')).toBeDefined();
    expect((await store.open('lasagna', { force: true }))?.slug).toBe('lasagna');
    expect(store.statusOf('lasagna')).toBe('ready');
  });

  it('is ready with no recipe for an unknown slug', async () => {
    expect(await store.open('nope')).toBeNull();
    expect(store.statusOf('nope')).toBe('ready');
    expect(store.bySlug('nope')).toBeUndefined();
  });

  it('is an error when the API cannot be reached, and a forced retry recovers', async () => {
    fake.failNextGet(new Error('down'));
    expect(await store.open('plain')).toBeNull();
    expect(store.statusOf('plain')).toBe('error');
    expect((await store.open('plain', { force: true }))?.slug).toBe('plain');
    expect(store.statusOf('plain')).toBe('ready');
  });

  it('forgets a recipe the API no longer has when it is opened again', async () => {
    await store.open('plain');
    await fake.remove('plain');
    expect(await store.open('plain', { force: true })).toBeNull();
    expect(store.bySlug('plain')).toBeUndefined();
  });

  it('loads only the recipes it does not have yet for a list of slugs, with their components', async () => {
    await store.open('plain');
    const getMany = spyOn(fake, 'getMany').and.callThrough();
    expect(await store.ensure(['plain', 'lasagna', 'lasagna', 'gone'])).toBeTrue();
    expect(getMany.calls.first().args[0]).toEqual(['lasagna', 'gone']);
    expect(store.componentsOf('lasagna').map((p) => p.recipe.slug)).toEqual(['red-sauce']);

    getMany.calls.reset();
    expect(await store.ensure(['plain', 'lasagna', 'red-sauce'])).toBeTrue();
    expect(getMany).not.toHaveBeenCalled();
  });

  it('says false for a list it could not load', async () => {
    fake.failNext(new Error('down'));
    expect(await store.ensure(['plain'])).toBeFalse();
    expect(store.bySlug('plain')).toBeUndefined();
  });
});

describe('RecipeStore asking the library', () => {
  let store: RecipeStore;
  let fake: HoldingRepository;

  /** True for a recipe the text "chili" finds: in its title, a tag or an ingredient. */
  const mentionsChili = (r: Recipe) =>
    r.title.toLowerCase().includes('chili') ||
    r.tags.some((t) => t.includes('chili')) ||
    r.ingredients.some((i) => i.name.toLowerCase().includes('chili'));

  beforeEach(() => {
    localStorage.clear();
    fake = new HoldingRepository();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    store = TestBed.inject(RecipeStore);
  });

  afterEach(() => localStorage.clear());

  it("lets a newer question's answer win over an older, slower one", async () => {
    fake.hold();
    const first = store.whenLoaded();
    expect(store.status()).toBe('loading');

    store.setQuery('chili');
    await store.whenLoaded();
    const chili = store.total();
    expect(chili).toBeGreaterThan(0);
    expect(chili).toBeLessThan(Recipes.length);
    expect(store.pageResults().every(mentionsChili)).toBeTrue();

    // The first, unfiltered answer arrives last and is dropped.
    fake.release();
    await first;
    expect(store.total()).toBe(chili);
    expect(store.pageResults().every(mentionsChili)).toBeTrue();
    expect(store.status()).toBe('ready');
  });

  it('keeps the last answer up, marked refreshing, while a newer question is out', async () => {
    await store.whenLoaded();
    expect(store.refreshing()).toBeFalse();
    const shown = store.pageResults();

    fake.hold();
    store.setQuery('chili');
    const pending = store.whenLoaded();
    expect(store.refreshing()).toBeTrue();
    expect(store.status()).toBe('ready');
    expect(store.pageResults()).toEqual(shown);

    fake.release();
    await pending;
    expect(store.refreshing()).toBeFalse();
    expect(store.pageResults().every(mentionsChili)).toBeTrue();
  });

  it('asks by itself while watched, re-asks after a write, and stops when unwatched', async () => {
    const unwatch = store.watchLibrary();
    // The summary is asked for as soon as the library is watched.
    expect(fake.calls.summary).toBe(1);
    TestBed.tick();
    expect(fake.calls.query).toBe(1);
    await store.whenLoaded();
    expect(fake.calls.query).toBe(1);

    store.setQuery('chili');
    TestBed.tick();
    // Asked by the store itself, before anyone waited on it.
    expect(fake.calls.query).toBe(2);
    await store.whenLoaded();
    expect(fake.calls.query).toBe(2);

    // A write while the library is up asks for the page and summary again at once.
    await store.toggleFav(store.pageResults()[0].slug);
    expect(fake.calls.query).toBe(3);
    expect(fake.calls.summary).toBe(2);
    await store.whenLoaded();

    unwatch();
    unwatch();
    store.setQuery('beef');
    TestBed.tick();
    expect(fake.calls.query).toBe(3);
  });

  it('asks a stale summary again when the library is watched again', async () => {
    const unwatch = store.watchLibrary();
    await store.loadSummary();
    unwatch();
    await store.add(fixture('new-one'));
    // Not watched: nothing is asked yet, only marked stale.
    expect(fake.calls.summary).toBe(1);
    store.watchLibrary();
    expect(fake.calls.summary).toBe(2);
  });

  it('finds a recipe a new one repeats: the same page first, else the same title', async () => {
    TestBed.resetTestingModule();
    const repo = new FakeRecipeRepository([
      fixture('soup', { title: 'Soup' }),
      fixture('chili', { title: "Grandma's Chili", sourceUrl: 'https://example.com/chili/' }),
    ]);
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(repo)] });
    const fresh = TestBed.inject(RecipeStore);

    const samePage = await fresh.findRepeat('Something Else', 'https://www.example.com/chili?ref=x');
    expect(samePage?.recipe.slug).toBe('chili');
    expect(samePage?.samePage).toBeTrue();
    // The recipe it names is kept, so the warning's link opens without asking again.
    expect(fresh.bySlug('chili')?.title).toBe("Grandma's Chili");

    const sameTitle = await fresh.findRepeat('  SOUP ', '');
    expect(sameTitle?.recipe.slug).toBe('soup');
    expect(sameTitle?.samePage).toBeFalse();

    expect(await fresh.findRepeat('Nothing Like It', '')).toBeNull();

    repo.failNext(new Error('down'));
    expect(await fresh.findRepeat('Soup', '')).toBeNull();
  });
});

describe('RecipeStore menu counts', () => {
  let store: RecipeStore;
  let fake: FakeRecipeRepository;

  beforeEach(() => {
    localStorage.clear();
    fake = new FakeRecipeRepository([
      fixture('stew', { tags: ['dinner', 'soup'], cookbooks: ['sam'] }),
      fixture('pie', { tags: ['dessert', 'pie'], cookbooks: ['bob'] }),
      fixture('cake', { tags: ['dessert', 'cake'], cookbooks: ['bob'] }),
    ]);
    TestBed.configureTestingModule({
      providers: [
        provideFakeRecipes(fake),
        provideFakeCookbooks(
          new FakeCookbookRepository([
            { id: 'sam', name: 'Sam' },
            { id: 'bob', name: 'Bob' },
          ]),
        ),
      ],
    });
    store = TestBed.inject(RecipeStore);
  });

  afterEach(() => localStorage.clear());

  it("counts each tag on the shelf, and the collection's own counts whatever the shelf", async () => {
    await store.loadSummary();
    expect(store.tagCounts()).toEqual({ dinner: 1, soup: 1, dessert: 2, pie: 1, cake: 1 });
    expect(store.collectionTotal()).toBe(3);

    store.selectedCookbooks.set(new Set(['bob']));
    await store.loadSummary();
    expect(store.tags()).toEqual(['cake', 'dessert', 'pie']);
    expect(store.tagCounts()).toEqual({ dessert: 2, pie: 1, cake: 1 });
    expect(store.collectionTotal()).toBe(3);
    expect(store.countIn('sam')).toBe(1);
    expect(fake.calls.summary).toBe(2);
  });

  it("asks for a new shelf's counts on its own while the library is watched", async () => {
    store.watchLibrary();
    await store.loadSummary();
    store.selectedCookbooks.set(new Set(['sam']));
    TestBed.tick();
    // Shares the request the shelf change already made.
    await store.loadSummary();
    expect(store.tags()).toEqual(['dinner', 'soup']);
    expect(fake.calls.summary).toBe(2);
  });

  it('keeps offering a tag still selected from another shelf, so it can be seen and cleared', async () => {
    store.toggleTag('dessert');
    store.selectedCookbooks.set(new Set(['sam']));
    await store.loadSummary();
    expect(store.tags()).not.toContain('dessert');
    expect(store.facets().find((f) => f.id === 'meal')?.options).toContain('dessert');
    expect(store.tagCounts()['dessert']).toBeUndefined();
  });
});

describe('the library shelf in the address', () => {
  const known = new Set(['sams-cookbook', 'bob']);

  it("reads no cookbook as Sam's, and all and none as themselves", () => {
    expect(shelfFor(undefined, known)).toEqual(['sams-cookbook']);
    expect(shelfFor('', known)).toEqual(['sams-cookbook']);
    expect(shelfFor('all', known)).toEqual([]);
    expect(shelfFor('none', known)).toEqual([NO_COOKBOOK]);
    expect(shelfFor('bob', known)).toEqual(['bob']);
  });

  it('opens everything for a cookbook that is not there, once the cookbooks are known', () => {
    expect(shelfFor('gone', known)).toEqual([]);
    expect(shelfFor('gone', null)).toEqual(['gone']);
    expect(shelfFor(undefined, new Set(['bob']))).toEqual([]);
  });

  it('writes a selection back as the value that opens it', () => {
    expect(shelfParam(new Set())).toBe('all');
    expect(shelfParam(new Set([NO_COOKBOOK]))).toBe('none');
    expect(shelfParam(new Set(['bob']))).toBe('bob');
  });
});

describe('RecipeStore when the device locks or unlocks', () => {
  afterEach(() => localStorage.clear());

  it('asks again, quietly, for the recipe on screen, and for the page and the summary', async () => {
    localStorage.clear();
    const fake = new FakeRecipeRepository();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    TestBed.inject(Storage).write('cookbook.deviceKey', '1234');
    const store = TestBed.inject(RecipeStore);
    store.watchLibrary();
    await store.whenLoaded();
    await store.loadSummary();
    await store.open('grandmas-chili');
    const before = { ...fake.calls };

    TestBed.inject(DeviceStore).lock();
    TestBed.tick();
    expect(store.access()).toBe(1);
    // The open one stays on screen while it is asked for again, quietly.
    expect(store.statusOf('grandmas-chili')).toBe('ready');
    await store.whenLoaded();
    await store.loadSummary();
    expect(fake.calls.get).toBe(before.get + 1);
    expect(fake.calls.query).toBeGreaterThan(before.query);
    expect(fake.calls.summary).toBeGreaterThan(before.summary);
    expect(store.bySlug('grandmas-chili')).toBeDefined();
  });
});

describe('CookbookStore and private cookbooks', () => {
  afterEach(() => localStorage.clear());

  it("says which recipes are in a private cookbook, and lists the cookbooks again when the device locks", async () => {
    localStorage.clear();
    const books = new FakeCookbookRepository([
      { id: 'sams-cookbook', name: "Sam's Cookbook" },
      { id: 'allrecipes', name: 'Allrecipes', private: true },
    ]);
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(), provideFakeCookbooks(books)] });
    TestBed.inject(Storage).write('cookbook.deviceKey', '1234');
    const cookbooks = TestBed.inject(CookbookStore);
    await cookbooks.whenLoaded();
    expect(cookbooks.holdsPrivate(fixture('a', { cookbooks: ['allrecipes'] }))).toBe(true);
    expect(cookbooks.holdsPrivate(fixture('b', { cookbooks: ['sams-cookbook'] }))).toBe(false);

    const list = spyOn(books, 'list').and.callThrough();
    TestBed.inject(DeviceStore).lock();
    TestBed.tick();
    await cookbooks.whenLoaded();
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe('RecipeStore dropping what a locked device may not see', () => {
  afterEach(() => localStorage.clear());

  it('drops a recipe on screen that the API no longer shows once the device locks', async () => {
    localStorage.clear();
    const fake = new FakeRecipeRepository();
    TestBed.configureTestingModule({ providers: [provideFakeRecipes(fake)] });
    TestBed.inject(Storage).write('cookbook.deviceKey', '1234');
    const store = TestBed.inject(RecipeStore);
    await store.open('grandmas-chili');
    // As the API answers a locked device for a recipe in a private cookbook.
    spyOn(fake, 'get').and.resolveTo(null);
    TestBed.inject(DeviceStore).lock();
    TestBed.tick();
    await new Promise((r) => setTimeout(r));
    expect(store.bySlug('grandmas-chili')).toBeUndefined();
    expect(store.statusOf('grandmas-chili')).toBe('ready');
  });
});
