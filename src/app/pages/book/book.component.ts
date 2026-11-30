import { DOCUMENT, DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BOOK_ORDERS, bookRecipes, bookSections, parseBookOrder } from '../../core/book';
import { CookbookStore } from '../../core/stores/cookbook.store';
import { Recipe } from '../../core/model/recipes.model';
import { RecipeStore } from '../../core/stores/recipe.store';
import { RecipeDetailComponent } from '../recipe-detail/recipe-detail.component';

/**
 * One cookbook as a printable book: a cover, the contents, then each recipe
 * on its own pages in the recipe page's print layout.
 *
 * It asks which cookbook first. The whole collection is thousands of recipes,
 * and drawing them all as one page stalls the browser, so nothing is drawn
 * until a cookbook is chosen (`?cookbook=<id>`), and then only that
 * cookbook's recipes are asked for. One too big to send at once (the API
 * refuses past 2,500) says so instead.
 *
 * Printing it from the browser gives the book without page numbers; Chrome
 * cannot number a contents page. `npm run book` prints it twice through
 * Chrome to learn where each recipe lands, fills the contents in, and numbers
 * the footers. It reads the `r<n>` anchors, the `data-book-page` slots, the
 * `data-book-ready` flag and `data-book-title` below, and the chooser's
 * `data-cookbook-id` links, so those are a contract with that script.
 */
@Component({
  selector: 'app-book',
  imports: [RouterLink, DatePipe, DecimalPipe, RecipeDetailComponent],
  templateUrl: './book.component.html',
  styleUrl: './book.component.scss',
})
export class BookComponent {
  private readonly document = inject(DOCUMENT);
  private readonly recipes = inject(RecipeStore);
  private readonly cookbooks = inject(CookbookStore);

  /** The `order` query parameter. */
  readonly order = input<string>();

  /** The `cookbook` query parameter: the id of the cookbook to print. */
  readonly cookbook = input<string>();

  protected readonly orders = BOOK_ORDERS;
  protected readonly current = computed(() => parseBookOrder(this.order()));
  protected readonly today = new Date();

  /** The chosen cookbook's recipes, and where asking for them stands. */
  private readonly bookRecipes = signal<readonly Recipe[]>([]);
  private readonly bookStatus = signal<'loading' | 'ready' | 'error'>('loading');

  constructor() {
    // The chooser's counts.
    void this.recipes.loadSummary();
    effect(() => {
      const book = this.chosen();
      if (!book) return;
      untracked(() => void this.loadBook(book.id));
    });
  }

  private async loadBook(id: string): Promise<void> {
    this.bookStatus.set('loading');
    try {
      const recipes = await this.recipes.inCookbook(id);
      if (this.chosen()?.id !== id) return;
      this.bookRecipes.set(recipes);
      this.bookStatus.set('ready');
    } catch {
      if (this.chosen()?.id === id) this.bookStatus.set('error');
    }
  }

  /** The cookbooks are in, and so is the chosen one's recipes, or the chooser's counts. */
  protected readonly loaded = computed(() => {
    if (this.cookbooks.status() !== 'ready') return false;
    if (this.chosen()) return this.bookStatus() !== 'loading';
    return this.recipes.summaryStatus() !== 'loading';
  });

  /** The chosen cookbook's recipes could not be had: too many to send at once, or the API is down. */
  protected readonly failed = computed(() => !!this.chosen() && this.bookStatus() === 'error');

  /** The cookbook being printed, or undefined until one is chosen (or when the id is unknown). */
  protected readonly chosen = computed(() => {
    const id = this.cookbook();
    return id ? this.cookbooks.byId(id) : undefined;
  });

  /** An id was given that matches no cookbook, once there is a list to check it against. */
  protected readonly unknown = computed(() => this.loaded() && !!this.cookbook() && !this.chosen());

  protected readonly ready = computed(() => this.loaded() && !!this.chosen());

  /** Each cookbook with how many recipes are filed in it, for the chooser. */
  protected readonly choices = computed(() =>
    this.cookbooks.cookbooks().map((book) => ({ book, count: this.recipes.countIn(book.id) })),
  );

  /** Sections with each recipe's anchor, numbered in print order. */
  protected readonly sections = computed(() => {
    const book = this.chosen();
    if (!book) return [];
    let n = 0;
    return bookSections(bookRecipes(this.bookRecipes(), book.id), this.current()).map((section) => ({
      label: section.label,
      entries: section.recipes.map((recipe) => ({ recipe, anchor: `r${n++}` })),
    }));
  });

  protected readonly count = computed(() =>
    this.sections().reduce((total, s) => total + s.entries.length, 0),
  );

  /**
   * The contents links are bare fragments because Chrome only keeps a link
   * inside the PDF when it points at the document's base URL. Under the app's
   * <base href> that would send a click on screen to the library, so on screen
   * the click scrolls to the recipe instead.
   */
  protected jump(event: Event, anchor: string): void {
    event.preventDefault();
    this.document.getElementById(anchor)?.scrollIntoView();
  }

  protected print(): void {
    this.document.defaultView?.print();
  }
}
