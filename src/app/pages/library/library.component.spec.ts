import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { GAP_FACET } from '../../core/facets';
import { photoSrcset, photoUrl } from '../../core/photos';
import { CookbookStore } from '../../core/stores/cookbook.store';
import { RecipeStore } from '../../core/stores/recipe.store';
import { Recipes } from '../../core/mock/recipes.mock';
import { LibraryPage, LibraryQuery } from '../../core/model/library.model';
import {
  FakeCookbookRepository,
  FakeRecipeRepository,
  provideFakeCookbooks,
  provideFakeRecipes,
} from '../../core/testing/fake-repositories';
import { LibraryComponent } from './library.component';

async function render(cookbooks?: FakeCookbookRepository, recipes?: FakeRecipeRepository) {
  localStorage.clear();
  TestBed.configureTestingModule({
    imports: [LibraryComponent],
    providers: [provideFakeRecipes(recipes), provideFakeCookbooks(cookbooks), provideRouter([])],
  });
  await TestBed.inject(CookbookStore).whenLoaded();
  const fixture = TestBed.createComponent(LibraryComponent);
  await settle(fixture);
  await TestBed.inject(RecipeStore).loadSummary();
  fixture.detectChanges();
  return fixture;
}

/**
 * Lets the library ask the API about what the test just changed, and shows
 * the answer: the page is asked for, not derived, so it arrives a tick later.
 */
async function settle(fixture: ComponentFixture<LibraryComponent>): Promise<void> {
  fixture.detectChanges();
  await TestBed.inject(RecipeStore).whenLoaded();
  fixture.detectChanges();
}

const triggers = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('[data-facet-trigger]')];

const titleText = (el: HTMLElement) => el.querySelector('h1')?.textContent?.trim();

const cardTitles = (el: HTMLElement) =>
  [...el.querySelectorAll('.grid .card h3')].map((h) => h.textContent?.trim());

describe('LibraryComponent cookbook switcher', () => {
  afterEach(() => localStorage.clear());

  const twoBooks = () =>
    new FakeCookbookRepository([
      { id: 'sam', name: "Sam's Cookbook" },
      { id: 'bob', name: "Bob's Cookbook" },
    ]);
  const filed = () =>
    new FakeRecipeRepository([
      { ...Recipes[0], slug: 'sams', title: 'Sams', cookbooks: ['sam'] },
      { ...Recipes[0], slug: 'bobs', title: 'Bobs', cookbooks: ['bob'] },
      { ...Recipes[0], slug: 'loose', title: 'Loose', cookbooks: [] },
    ]);
  const shelfTrigger = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('h1 button');
  const shelfOptions = (el: HTMLElement) => [
    ...el.querySelectorAll<HTMLButtonElement>('.shelf-menu [role="menuitemradio"]'),
  ];

  it('is a plain title with one cookbook', async () => {
    const el = (await render()).nativeElement as HTMLElement;
    expect(titleText(el)).toBe('All Cookbooks');
    expect(shelfTrigger(el)).toBeNull();
  });

  it('switches cookbook from the title instead of a facet', async () => {
    const fixture = await render(twoBooks(), filed());
    const el = fixture.nativeElement as HTMLElement;
    expect(triggers(el).some((t) => t.dataset['facetTrigger'] === 'cookbook')).toBe(false);
    expect(shelfTrigger(el)!.getAttribute('aria-expanded')).toBe('false');

    shelfTrigger(el)!.click();
    fixture.detectChanges();
    expect(shelfOptions(el).map((o) => o.querySelector('.shelf-name')?.textContent?.trim())).toEqual([
      'All Cookbooks',
      "Sam's Cookbook",
      "Bob's Cookbook",
      'Not in a cookbook',
    ]);
    expect(shelfOptions(el)[0].getAttribute('aria-checked')).toBe('true');

    shelfOptions(el)[2].click();
    await settle(fixture);
    expect(titleText(el)).toBe("Bob's Cookbook");
    expect(cardTitles(el)).toEqual(['Bobs']);
    expect(el.querySelector('.shelf-menu')).toBeNull();

    shelfTrigger(el)!.click();
    fixture.detectChanges();
    shelfOptions(el)[0].click();
    await settle(fixture);
    expect(titleText(el)).toBe('All Cookbooks');
    expect(cardTitles(el)).toEqual(['Sams', 'Bobs', 'Loose']);
  });

  it('finds the recipes filed in no cookbook, and says how many there are', async () => {
    const fixture = await render(twoBooks(), filed());
    const el = fixture.nativeElement as HTMLElement;
    shelfTrigger(el)!.click();
    fixture.detectChanges();
    const unfiled = shelfOptions(el).at(-1)!;
    expect(unfiled.querySelector('.option-count')?.textContent?.trim()).toBe('1');

    unfiled.click();
    await settle(fixture);
    expect(titleText(el)).toBe('Not in a cookbook');
    expect(cardTitles(el)).toEqual(['Loose']);
  });

  it('leaves that choice off the read-only site, where nothing can be filed', async () => {
    const recipes = filed();
    recipes.writable = false;
    const fixture = await render(twoBooks(), recipes);
    const el = fixture.nativeElement as HTMLElement;
    shelfTrigger(el)!.click();
    fixture.detectChanges();
    expect(shelfOptions(el).map((o) => o.querySelector('.shelf-name')?.textContent?.trim())).toEqual([
      'All Cookbooks',
      "Sam's Cookbook",
      "Bob's Cookbook",
    ]);
  });

  it('keeps the chosen cookbook through Clear filters', async () => {
    const fixture = await render(twoBooks(), filed());
    const el = fixture.nativeElement as HTMLElement;
    shelfTrigger(el)!.click();
    fixture.detectChanges();
    shelfOptions(el)[2].click();
    TestBed.inject(RecipeStore).setQuery('zzz-no-such-thing');
    await settle(fixture);

    el.querySelector<HTMLButtonElement>('.empty .btn-outline')!.click();
    await settle(fixture);
    expect(titleText(el)).toBe("Bob's Cookbook");
    expect(cardTitles(el)).toEqual(['Bobs']);
  });
});

describe('LibraryComponent favorites toggle', () => {
  afterEach(() => localStorage.clear());

  it('leads the filter row', async () => {
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    const first = el.querySelector<HTMLButtonElement>('.facet-bar button')!;
    expect(first.textContent).toContain('Favorites');
    expect(first.getAttribute('aria-pressed')).toBe('false');

    first.click();
    fixture.detectChanges();
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(TestBed.inject(RecipeStore).favsOnly()).toBe(true);
  });
});

describe('LibraryComponent More menu', () => {
  afterEach(() => localStorage.clear());

  const tagged = (tags: string[]) =>
    new FakeRecipeRepository([{ ...Recipes[0], slug: 'a', title: 'A', tags }]);
  const ids = (el: HTMLElement) => triggers(el).map((t) => t.dataset['facetTrigger']);

  it('folds Ingredient and Other into More, and chips keep their own names', async () => {
    const fixture = await render(undefined, tagged(['dinner', 'broccoli', 'zzz-odd']));
    const el = fixture.nativeElement as HTMLElement;
    expect(ids(el)).toContain('more');
    expect(ids(el)).not.toContain('ingredient');
    expect(ids(el)).not.toContain('other');

    const more = triggers(el).find((t) => t.dataset['facetTrigger'] === 'more')!;
    more.click();
    fixture.detectChanges();
    const groups = [...el.querySelectorAll('#facet-more .facet-group-label')].map((h) =>
      h.textContent?.trim(),
    );
    expect(groups).toEqual(['Ingredient', 'Other']);

    const broccoli = [...el.querySelectorAll('#facet-more .facet-option')].find((o) =>
      o.textContent?.includes('Broccoli'),
    )!;
    broccoli.querySelector<HTMLInputElement>('input')!.click();
    fixture.detectChanges();
    expect(more.querySelector('.facet-count')?.textContent?.trim()).toBe('1');
    expect(el.querySelector('.active-filters')?.textContent).toContain('Ingredient');
    expect(TestBed.inject(RecipeStore).isTagSelected('broccoli')).toBe(true);
  });

  it('gives Sweets its own trigger and folds Method, Diet, Ingredient and Other into More', async () => {
    const fixture = await render(
      undefined,
      tagged(['main dish', 'cookies', 'microwave', 'diabetic', 'broccoli', 'zzz-odd']),
    );
    const el = fixture.nativeElement as HTMLElement;
    expect(ids(el)).toEqual(['meal', 'sweets', 'more', 'gaps']);
    triggers(el).find((t) => t.dataset['facetTrigger'] === 'more')!.click();
    fixture.detectChanges();
    expect([...el.querySelectorAll('#facet-more .facet-group-label')].map((h) => h.textContent?.trim())).toEqual(
      ['Method', 'Diet', 'Ingredient', 'Other'],
    );
  });

  it('leaves a lone overflow facet as itself', async () => {
    const el = (await render(undefined, tagged(['dinner', 'broccoli']))).nativeElement;
    expect(ids(el)).toContain('ingredient');
    expect(ids(el)).not.toContain('more');
  });
});

describe('LibraryComponent needs-work facet', () => {
  afterEach(() => localStorage.clear());

  const hasGapFacet = (el: HTMLElement) =>
    triggers(el).some((t) => t.dataset['facetTrigger'] === GAP_FACET);

  it('offers Needs work where recipes can be edited', async () => {
    const el = (await render()).nativeElement as HTMLElement;
    expect(hasGapFacet(el)).toBe(true);
  });

  it('leaves Needs work off the read-only site', async () => {
    const recipes = new FakeRecipeRepository();
    recipes.writable = false;
    const el = (await render(undefined, recipes)).nativeElement as HTMLElement;
    expect(hasGapFacet(el)).toBe(false);
    expect(triggers(el).length).toBeGreaterThan(0);
  });
});

describe('LibraryComponent cards', () => {
  afterEach(() => localStorage.clear());

  const photographed = (n: number) =>
    new FakeRecipeRepository(
      Array.from({ length: n }, (_, i) => ({
        ...Recipes[0],
        slug: `r${i}`,
        title: `R${i}`,
        photo: `https://example.com/r${i}.jpg`,
      })),
    );

  it('leaves the title as the one link to a recipe for assistive tech and the keyboard', async () => {
    const el = (await render(undefined, photographed(1))).nativeElement as HTMLElement;
    const photoLink = el.querySelector('.card .card-link')!;
    expect(photoLink.getAttribute('aria-hidden')).toBe('true');
    expect(photoLink.getAttribute('tabindex')).toBe('-1');
    expect(el.querySelector('.card h3 a')?.textContent?.trim()).toBe('R0');
  });

  it('heads the results, so card titles do not skip a level', async () => {
    const el = (await render(undefined, photographed(2))).nativeElement as HTMLElement;
    expect(el.querySelector('.result-bar h2')?.textContent?.trim()).toBe('2 recipes');
  });

  it('shows photos resized by the API, falling back to the original and then the placeholder', async () => {
    const fixture = await render(undefined, photographed(1));
    const el = fixture.nativeElement as HTMLElement;
    const img = () => el.querySelector<HTMLImageElement>('.card-photo img');
    const original = 'https://example.com/r0.jpg';

    expect(img()!.getAttribute('src')).toBe(photoUrl(original, 400));
    expect(img()!.getAttribute('srcset')).toBe(photoSrcset(original, [400, 800]));
    expect(img()!.getAttribute('sizes')).toBeTruthy();

    img()!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(img()!.getAttribute('src')).toBe(original);
    expect(img()!.hasAttribute('srcset')).toBe(false);

    img()!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(img()).toBeNull();
    expect(el.querySelector('.card-photo app-no-photo svg')).not.toBeNull();
  });

  it('shows a recipe with no photo as the cookbook mark, hidden from assistive tech', async () => {
    const recipe = { ...Recipes[0], slug: 'bare', title: 'Bare Chili', photo: undefined };
    const el = (await render(undefined, new FakeRecipeRepository([recipe]))).nativeElement as HTMLElement;
    const mark = el.querySelector('.card-photo app-no-photo');
    expect(mark?.querySelector('svg')).not.toBeNull();
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
  });

  it('leaves a missing photo to the placeholder, and badges only what else is missing', async () => {
    const steps = ['Brown the beef.', 'Add the beans.', 'Simmer.'];
    const el = (
      await render(
        undefined,
        new FakeRecipeRepository([
          { ...Recipes[0], slug: 'whole', title: 'Whole', photo: undefined, steps },
          { ...Recipes[0], slug: 'bare', title: 'Bare', photo: undefined, steps: [] },
        ]),
      )
    ).nativeElement as HTMLElement;
    const badge = (title: string) =>
      [...el.querySelectorAll('.grid .card')]
        .find((c) => c.querySelector('h3')?.textContent?.trim() === title)!
        .querySelector('.gap-badge')
        ?.textContent?.trim();
    expect(badge('Whole')).toBeUndefined();
    expect(badge('Bare')).toBe('No method');
  });

  it('loads the first row of photos eagerly, the first at high priority', async () => {
    const el = (await render(undefined, photographed(5))).nativeElement as HTMLElement;
    const imgs = [...el.querySelectorAll<HTMLImageElement>('.card-photo img')];
    expect(imgs.map((i) => i.getAttribute('loading'))).toEqual([
      'eager',
      'eager',
      'eager',
      'lazy',
      'lazy',
    ]);
    expect(imgs.map((i) => i.getAttribute('fetchpriority'))).toEqual([
      'high',
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('LibraryComponent pages', () => {
  afterEach(() => localStorage.clear());

  const many = (n: number) =>
    new FakeRecipeRepository(
      Array.from({ length: n }, (_, i) => ({
        ...Recipes[0],
        slug: `r${String(i).padStart(4, '0')}`,
        title: `Recipe ${String(i).padStart(4, '0')}`,
        component: false,
      })),
    );
  const pager = (el: HTMLElement) => el.querySelector<HTMLElement>('nav.pager');
  const pageButton = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('nav.pager button')].find(
      (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
    )!;

  it('shows 48 recipes a page, and moves between pages', async () => {
    const fixture = await render(undefined, many(100));
    const el = fixture.nativeElement as HTMLElement;
    expect(cardTitles(el).length).toBe(48);
    expect(cardTitles(el)[0]).toBe('Recipe 0000');
    expect(pager(el)?.querySelector('.pager-status')?.textContent?.trim()).toBe('1–48 of 100');
    expect(pageButton(el, 'Previous').disabled).toBe(true);

    pageButton(el, 'Next').click();
    await settle(fixture);
    expect(cardTitles(el)[0]).toBe('Recipe 0048');
    expect(pageButton(el, 'Page 2').getAttribute('aria-current')).toBe('page');
    expect(pager(el)?.querySelector('.pager-status')?.textContent?.trim()).toBe('49–96 of 100');

    pageButton(el, 'Page 3').click();
    await settle(fixture);
    expect(cardTitles(el)).toEqual(['Recipe 0096', 'Recipe 0097', 'Recipe 0098', 'Recipe 0099']);
    expect(pageButton(el, 'Next').disabled).toBe(true);
  });

  it('counts every result, not just the page, with a thousands separator', async () => {
    const el = (await render(undefined, many(1200))).nativeElement as HTMLElement;
    expect(el.querySelector('.result-count')?.textContent?.trim()).toBe('1,200 recipes');
  });

  it('goes back to the first page when the search changes', async () => {
    const fixture = await render(undefined, many(100));
    const el = fixture.nativeElement as HTMLElement;
    pageButton(el, 'Next').click();
    await settle(fixture);
    expect(cardTitles(el)[0]).toBe('Recipe 0048');
    TestBed.inject(RecipeStore).setQuery('Recipe');
    await settle(fixture);
    expect(cardTitles(el)[0]).toBe('Recipe 0000');
  });

  it('has no pager when everything fits on one page', async () => {
    const el = (await render(undefined, many(48))).nativeElement as HTMLElement;
    expect(cardTitles(el).length).toBe(48);
    expect(pager(el)).toBeNull();
  });
});

describe('LibraryComponent surprise me', () => {
  afterEach(() => localStorage.clear());

  const button = (el: HTMLElement) =>
    el.querySelector<HTMLButtonElement>('.controls button[aria-label="Surprise me"]')!;

  it('disables Surprise me with no results', async () => {
    const fixture = await render();
    const store = TestBed.inject(RecipeStore);
    store.setQuery('zzz-no-such-thing');
    await store.whenLoaded();
    fixture.detectChanges();
    expect(button(fixture.nativeElement).disabled).toBe(true);
  });

  it('navigates to the picked recipe', async () => {
    const fixture = await render();
    const store = TestBed.inject(RecipeStore);
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    const pick = store.pageResults()[0];
    spyOn(store, 'surprise').and.resolveTo(pick);
    const el = fixture.nativeElement as HTMLElement;
    expect(button(el).disabled).toBe(false);
    button(el).click();
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith(['/recipes', pick.slug]);
  });
});

describe('LibraryComponent what can I make', () => {
  afterEach(() => localStorage.clear());

  const ing = (name: string) => ({ qty: 1, unit: '', name, aisle: 'pantry' as const });

  it('switches the placeholder and shows "Uses 2 of 3" on cards in have mode', async () => {
    const recipe = {
      ...Recipes[0],
      slug: 'stir-fry',
      title: 'Stir fry',
      component: false,
      components: undefined,
      ingredients: [ing('chicken'), ing('rice'), ing('broccoli'), ing('salt')],
    };
    const fixture = await render(undefined, new FakeRecipeRepository([recipe]));
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector<HTMLInputElement>('.search input')!;
    const toggle = [...el.querySelectorAll<HTMLButtonElement>('.search button')].find((b) =>
      b.textContent?.includes('What can I make?'),
    )!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(el.textContent).not.toContain('Uses');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(input.placeholder).toBe('List what you have: chicken, rice, broccoli');
    expect(document.activeElement).toBe(input);

    TestBed.inject(RecipeStore).setQuery('chicken, rice');
    await settle(fixture);
    expect(el.querySelector('.card-meta')?.textContent).toContain('Uses 2 of 3');
  });
});

// Skipped while the Sort control is commented out of the library template.
xdescribe('LibraryComponent sort', () => {
  afterEach(() => localStorage.clear());

  it('changes the order from the Sort select', async () => {
    const base = Recipes[0];
    const fixture = await render(
      undefined,
      new FakeRecipeRepository([
        { ...base, slug: 'fresh', title: 'Fresh', cooked: 1, lastCooked: '2026-10-30T00:00:00.000Z' },
        { ...base, slug: 'stale', title: 'Stale', cooked: 1, lastCooked: '2026-01-01T00:00:00.000Z' },
      ]),
    );
    const el = fixture.nativeElement as HTMLElement;
    const store = TestBed.inject(RecipeStore);
    const titlesOf = () =>
      [...el.querySelectorAll('.grid .card h3')].map((h) => h.textContent?.trim());
    expect(titlesOf()).toEqual(['Fresh', 'Stale']);
    const select = el.querySelector<HTMLSelectElement>('.sort select')!;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual([
      'Library order',
      'Not cooked lately',
    ]);
    select.value = 'stale';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(store.sort()).toBe('stale');
    expect(titlesOf()).toEqual(['Stale', 'Fresh']);
  });

  it('hides the Sort select in have mode, where results rank by coverage', async () => {
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.sort select')).not.toBeNull();
    TestBed.inject(RecipeStore).mode.set('have');
    fixture.detectChanges();
    expect(el.querySelector('.sort')).toBeNull();
    TestBed.inject(RecipeStore).mode.set('search');
    fixture.detectChanges();
    expect(el.querySelector('.sort select')).not.toBeNull();
  });
});

describe('LibraryComponent favorites', () => {
  afterEach(() => localStorage.clear());

  const seed = () => [
    { ...Recipes[0], slug: 'fav', title: 'Fav', favorite: true },
    { ...Recipes[0], slug: 'plain', title: 'Plain' },
  ];
  const card = (el: HTMLElement, title: string) =>
    [...el.querySelectorAll<HTMLElement>('.grid .card')].find(
      (c) => c.querySelector('h3')?.textContent?.trim() === title,
    )!;

  it('shows a static star, not a button, on a locked device', async () => {
    const fake = new FakeRecipeRepository(seed());
    fake.writable = false;
    const fixture = await render(undefined, fake);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('button.fav-toggle')).toBeNull();
    const star = card(el, 'Fav').querySelector('.fav-static');
    expect(star?.getAttribute('aria-label')).toBe('Favorite');
    expect(star?.getAttribute('fontIcon')).toBe('star');
    expect(card(el, 'Plain').querySelector('.fav-static')).toBeNull();
  });

  it('toggles through the store on an unlocked device', async () => {
    localStorage.clear();
    localStorage.setItem('cookbook.deviceKey', JSON.stringify('sesame'));
    const fake = new FakeRecipeRepository(seed());
    fake.writable = false;
    TestBed.configureTestingModule({
      imports: [LibraryComponent],
      providers: [provideFakeRecipes(fake), provideFakeCookbooks(), provideRouter([])],
    });
    await TestBed.inject(RecipeStore).whenLoaded();
    const fixture = TestBed.createComponent(LibraryComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const toggle = card(el, 'Plain').querySelector<HTMLButtonElement>('button.fav-toggle')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(TestBed.inject(RecipeStore).isFav('plain')).toBeTrue();
    expect(card(el, 'Plain').querySelector('button.fav-toggle')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('restores the star silently when the write fails', async () => {
    const fake = new FakeRecipeRepository(seed());
    const fixture = await render(undefined, fake);
    const el = fixture.nativeElement as HTMLElement;
    fake.failNext({ status: 503 });
    card(el, 'Fav').querySelector<HTMLButtonElement>('button.fav-toggle')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(card(el, 'Fav').querySelector('button.fav-toggle')!.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('LibraryComponent while a question is out', () => {
  afterEach(() => localStorage.clear());

  /** A fake whose library answers wait while `hold()` is on. */
  class HeldQuery extends FakeRecipeRepository {
    private gate: Promise<void> | null = null;
    release: () => void = () => undefined;
    hold(): void {
      this.gate = new Promise<void>((resolve) => (this.release = resolve));
    }
    override async query(query: LibraryQuery): Promise<LibraryPage> {
      if (this.gate) await this.gate;
      return super.query(query);
    }
  }

  it('keeps the last answer on screen, dimmed, until the next one arrives', async () => {
    const repo = new HeldQuery();
    const fixture = await render(undefined, repo);
    const el = fixture.nativeElement as HTMLElement;
    const before = cardTitles(el);
    const grid = () => el.querySelector('.grid')!;

    repo.hold();
    TestBed.inject(RecipeStore).setQuery('spaghetti');
    TestBed.tick();
    fixture.detectChanges();
    expect(grid().classList).toContain('refreshing');
    expect(grid().getAttribute('aria-busy')).toBe('true');
    expect(cardTitles(el)).toEqual(before);
    expect(el.querySelector('.card.skeleton')).toBeNull();

    repo.release();
    await settle(fixture);
    expect(grid().classList).not.toContain('refreshing');
    expect(cardTitles(el)).toContain("Grandma's Spaghetti");
    expect(cardTitles(el).length).toBeLessThan(before.length);
  });
});

describe('LibraryComponent counts', () => {
  afterEach(() => localStorage.clear());

  it('counts each option on the shelf, and each cookbook in the switcher', async () => {
    const fixture = await render(
      new FakeCookbookRepository([
        { id: 'sam', name: "Sam's Cookbook" },
        { id: 'bob', name: "Bob's Cookbook" },
      ]),
      new FakeRecipeRepository([
        { ...Recipes[0], slug: 'a', title: 'A', tags: ['dinner'], cookbooks: ['sam'] },
        { ...Recipes[0], slug: 'b', title: 'B', tags: ['dinner', 'breakfast'], cookbooks: ['bob'] },
      ]),
    );
    const el = fixture.nativeElement as HTMLElement;
    const mealCounts = () => {
      triggers(el).find((t) => t.dataset['facetTrigger'] === 'meal')!.click();
      fixture.detectChanges();
      const counts = [...el.querySelectorAll('#facet-meal .facet-option')].map((o) => [
        o.querySelector('span')?.textContent?.trim(),
        o.querySelector('.option-count')?.textContent?.trim(),
      ]);
      triggers(el).find((t) => t.dataset['facetTrigger'] === 'meal')!.click();
      fixture.detectChanges();
      return counts;
    };
    expect(mealCounts()).toEqual([
      ['Breakfast', '1'],
      ['Dinner', '2'],
    ]);

    el.querySelector<HTMLButtonElement>('h1 button')!.click();
    fixture.detectChanges();
    const shelf = [...el.querySelectorAll('.shelf-menu [role="menuitemradio"]')];
    expect(shelf.map((o) => o.querySelector('.option-count')?.textContent?.trim())).toEqual(['2', '1', '1', '0']);

    (shelf[2] as HTMLButtonElement).click();
    await settle(fixture);
    await TestBed.inject(RecipeStore).loadSummary();
    fixture.detectChanges();
    expect(mealCounts()).toEqual([
      ['Breakfast', '1'],
      ['Dinner', '1'],
    ]);
  });
});

describe('LibraryComponent ?cookbook=', () => {
  afterEach(() => localStorage.clear());

  const books = () =>
    new FakeCookbookRepository([
      { id: 'sams-cookbook', name: "Sam's Cookbook" },
      { id: 'bob', name: "Bob's Cookbook" },
    ]);
  const recipes = () =>
    new FakeRecipeRepository([
      { ...Recipes[0], slug: 'sams', title: 'Sams', cookbooks: ['sams-cookbook'] },
      { ...Recipes[0], slug: 'bobs', title: 'Bobs', cookbooks: ['bob'] },
      { ...Recipes[0], slug: 'loose', title: 'Loose', cookbooks: [] },
    ]);

  async function renderAt(param?: string) {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [LibraryComponent],
      providers: [provideFakeRecipes(recipes()), provideFakeCookbooks(books()), provideRouter([])],
    });
    await TestBed.inject(CookbookStore).whenLoaded();
    const fixture = TestBed.createComponent(LibraryComponent);
    if (param !== undefined) fixture.componentRef.setInput('cookbook', param);
    await settle(fixture);
    return fixture;
  }

  it("opens Sam's Cookbook when the address names none", async () => {
    const el = (await renderAt()).nativeElement as HTMLElement;
    expect(titleText(el)).toBe("Sam's Cookbook");
    expect(cardTitles(el)).toEqual(['Sams']);
  });

  const shelves: [string, string, string[]][] = [
    ['bob', "Bob's Cookbook", ['Bobs']],
    ['all', 'All Cookbooks', ['Sams', 'Bobs', 'Loose']],
    ['none', 'Not in a cookbook', ['Loose']],
    // A deleted cookbook or an old link opens everything rather than nothing.
    ['no-such-cookbook', 'All Cookbooks', ['Sams', 'Bobs', 'Loose']],
  ];
  for (const [param, title, cards] of shelves) {
    it(`opens ?cookbook=${param} on ${title}`, async () => {
      const el = (await renderAt(param)).nativeElement as HTMLElement;
      expect(titleText(el)).toBe(title);
      expect(cardTitles(el)).toEqual(cards);
    });
  }

  it('puts a chosen shelf in the address, and remembers it for the links back', async () => {
    const fixture = await renderAt();
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('h1 button')!.click();
    fixture.detectChanges();
    el.querySelectorAll<HTMLButtonElement>('.shelf-menu [role="menuitemradio"]')[0].click();
    await settle(fixture);
    expect(titleText(el)).toBe('All Cookbooks');
    expect(navigate).toHaveBeenCalledOnceWith([], { queryParams: { cookbook: 'all' }, queryParamsHandling: 'merge' });
    expect(TestBed.inject(RecipeStore).libraryParams()).toEqual({ cookbook: 'all' });
  });

  it('follows the address when it changes while the library is up, as Back does', async () => {
    const fixture = await renderAt('bob');
    fixture.componentRef.setInput('cookbook', 'sams-cookbook');
    await settle(fixture);
    expect(cardTitles(fixture.nativeElement)).toEqual(['Sams']);
  });
});

describe('LibraryComponent private cookbooks', () => {
  afterEach(() => localStorage.clear());

  it("loads a private recipe's photo from its own site, and marks its cookbook private", async () => {
    const fixture = await render(
      new FakeCookbookRepository([
        { id: 'sams-cookbook', name: "Sam's Cookbook" },
        { id: 'allrecipes', name: 'Allrecipes', private: true },
      ]),
      new FakeRecipeRepository([
        { ...Recipes[0], slug: 'mine', title: 'Mine', photo: 'https://example.com/mine.jpg', cookbooks: ['sams-cookbook'] },
        { ...Recipes[0], slug: 'theirs', title: 'Theirs', photo: 'https://example.com/theirs.jpg', cookbooks: ['allrecipes'] },
      ]),
    );
    const store = TestBed.inject(RecipeStore);
    store.selectedCookbooks.set(new Set());
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const src = (title: string) =>
      [...el.querySelectorAll('.grid .card')]
        .find((c) => c.querySelector('h3')?.textContent?.trim() === title)!
        .querySelector('img')!
        .getAttribute('src');
    expect(src('Mine')).toBe(photoUrl('https://example.com/mine.jpg', 400));
    expect(src('Theirs')).toBe('https://example.com/theirs.jpg');

    el.querySelector<HTMLButtonElement>('h1 button')!.click();
    fixture.detectChanges();
    const locks = [...el.querySelectorAll('.shelf-menu [role="menuitemradio"]')].map((o) => !!o.querySelector('.shelf-private'));
    expect(locks).toEqual([false, false, true, false]);
  });
});
