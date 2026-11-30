import { Recipe } from '../model/recipes.model';
import { RecipeStore } from '../stores/recipe.store';

/**
 * Every result for the store's current question, in order: the store holds one
 * page, so this walks them all and comes back to the first. Each recipe ends
 * up in the store's cache, so `bySlug` finds it afterwards, which is how a
 * test gets "the whole library loaded" now that the app never loads it.
 */
export async function allResults(store: RecipeStore): Promise<Recipe[]> {
  store.page.set(1);
  await store.whenLoaded();
  const all = [...store.pageResults()];
  const pages = store.pageCount();
  for (let page = 2; page <= pages; page++) {
    store.page.set(page);
    await store.whenLoaded();
    all.push(...store.pageResults());
  }
  if (pages > 1) {
    store.page.set(1);
    await store.whenLoaded();
  }
  return all;
}

/** The slugs of `allResults`. */
export async function allSlugs(store: RecipeStore): Promise<string[]> {
  return (await allResults(store)).map((r) => r.slug);
}
