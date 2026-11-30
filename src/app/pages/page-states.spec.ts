import { InputSignal, Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';
import { LibraryPage, LibraryQuery } from '../core/model/library.model';
import { Recipe } from '../core/model/recipes.model';
import {
  FakeCookbookRepository,
  FakeRecipeRepository,
  provideFakeCookbooks,
  provideFakeRecipes,
} from '../core/testing/fake-repositories';
import { CookModeComponent } from './cook-mode/cook-mode.component';
import { LibraryComponent } from './library/library.component';
import { RecipeDetailComponent } from './recipe-detail/recipe-detail.component';

/**
 * A fake whose reads stay pending until the test settles them: the library's
 * page (`query`) and a recipe by slug (`get`), the two loads a screen waits on.
 */
class HeldRecipeRepository extends FakeRecipeRepository {
  private held: { resolve: () => void; reject: () => void }[] = [];
  readCalls = 0;

  private hold<T>(read: () => Promise<T>): Promise<T> {
    this.readCalls++;
    return new Promise<T>((resolve, reject) => {
      this.held.push({
        resolve: () => void read().then(resolve, reject),
        reject: () => reject(new Error('down')),
      });
    });
  }

  override query(query: LibraryQuery): Promise<LibraryPage> {
    return this.hold(() => super.query(query));
  }

  override get(slug: string): Promise<Recipe | null> {
    return this.hold(() => super.get(slug));
  }

  /** Resolves once a read is waiting, for loads that start a few ticks after the test acts. */
  async asked(): Promise<void> {
    while (this.held.length === 0) await new Promise((r) => setTimeout(r));
  }

  resolve(): void {
    this.held.shift()?.resolve();
  }

  reject(): void {
    this.held.shift()?.reject();
  }
}

function setup(): HeldRecipeRepository {
  const repo = new HeldRecipeRepository();
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes, withComponentInputBinding()),
      ...provideFakeRecipes(repo),
      // The seed's one cookbook is the default shelf, so the library opens on
      // it and asks for its page once.
      ...provideFakeCookbooks(new FakeCookbookRepository()),
    ],
  });
  return repo;
}

/** Lets a settled read's answer reach the store and the screen. */
async function settled(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r));
}

describe('library states', () => {
  it('shows skeleton cards while loading, not the empty copy', () => {
    setup();
    const fixture = TestBed.createComponent(LibraryComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-state="loading"]')).not.toBeNull();
    expect(el.querySelectorAll('.card.skeleton').length).toBe(6);
    expect(el.textContent).not.toContain('Nothing matches');
    expect(el.textContent).not.toContain('No recipes match');
  });

  it('shows an error with Try again, and retrying loads the cards', async () => {
    const repo = setup();
    const fixture = TestBed.createComponent(LibraryComponent);
    fixture.detectChanges();
    repo.reject();
    await settled();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-state="error"]')).not.toBeNull();
    const retry = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Try again',
    ) as HTMLButtonElement;
    expect(retry).toBeDefined();

    retry.click();
    expect(repo.readCalls).toBe(2);
    repo.resolve();
    await settled();
    fixture.detectChanges();
    expect(el.querySelector('[data-state="error"]')).toBeNull();
    expect(el.querySelectorAll('.card:not(.skeleton)').length).toBeGreaterThan(0);
  });
});

for (const [name, component] of [
  ['recipe detail', RecipeDetailComponent],
  ['cook mode', CookModeComponent],
] as [string, Type<{ slug: InputSignal<string> }>][]) {
  describe(`${name} states`, () => {
    it('shows loading, not "not found", until the recipe arrives', async () => {
      const repo = setup();
      const fixture = TestBed.createComponent(component);
      fixture.componentRef.setInput('slug', 'grandmas-spaghetti');
      fixture.detectChanges();
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('[data-state="loading"]')).not.toBeNull();
      expect(el.textContent).not.toContain('No recipe by that name');

      repo.resolve();
      await settled();
      fixture.detectChanges();
      expect(el.querySelector('[data-state="loading"]')).toBeNull();
      expect(el.textContent).toContain("Grandma's Spaghetti");
    });

    it('says the server is down, not that the recipe is missing, and retries', async () => {
      const repo = setup();
      const fixture = TestBed.createComponent(component);
      fixture.componentRef.setInput('slug', 'grandmas-spaghetti');
      fixture.detectChanges();
      repo.reject();
      await settled();
      fixture.detectChanges();
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('[data-state="error"]')).not.toBeNull();
      expect(el.textContent).not.toContain('No recipe by that name');

      const retry = Array.from(el.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Try again',
      ) as HTMLButtonElement;
      retry.click();
      expect(repo.readCalls).toBe(2);
      repo.resolve();
      await settled();
      fixture.detectChanges();
      expect(el.querySelector('[data-state="error"]')).toBeNull();
      expect(el.textContent).toContain("Grandma's Spaghetti");
    });

    it('shows not-found for an unknown slug once loaded', async () => {
      const repo = setup();
      const fixture = TestBed.createComponent(component);
      fixture.componentRef.setInput('slug', 'no-such-recipe');
      fixture.detectChanges();
      repo.resolve();
      await settled();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('No recipe by that name');
    });
  });
}

describe('recipeTitle resolver', () => {
  it('waits for the recipe and titles the tab with it', async () => {
    const repo = setup();
    const harness = await RouterTestingHarness.create();
    const nav = harness.navigateByUrl('/recipes/grandmas-spaghetti');
    // The resolver asks for the recipe once the navigation reaches it.
    await repo.asked();
    repo.resolve();
    await nav;
    expect(TestBed.inject(Title).getTitle()).not.toBe("My Cookbooks");
    expect(TestBed.inject(Title).getTitle()).toContain('Spaghetti');
  });
});

describe('library list toggle', () => {
  async function render(): Promise<ComponentFixture<LibraryComponent>> {
    const repo = setup();
    const fixture = TestBed.createComponent(LibraryComponent);
    fixture.detectChanges();
    repo.resolve();
    await settled();
    fixture.detectChanges();
    return fixture;
  }

  const toggles = (fixture: ComponentFixture<LibraryComponent>): string[] =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.card-actions button'))
      .map((b) => b.textContent?.trim() ?? '')
      .filter((t) => /^(List|On list)$/.test(t));

  it('shows the list toggle on cards in the dev environment', async () => {
    const fixture = await render();
    expect(toggles(fixture).length).toBeGreaterThan(0);
  });

  it('shows no list toggle on cards in a production build', async () => {
    const fixture = await render();
    // Simulates a production build, where environment.production is true.
    (fixture.componentInstance as unknown as { showListControls: boolean }).showListControls =
      false;
    // A plain field, so tell the view to look again.
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(toggles(fixture).length).toBe(0);
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.card-actions button').length,
    ).toBeGreaterThan(0);
  });
});
