import {
  GAP_FACET,
  GAP_OPTIONS,
  COOKBOOK_FACET,
  cookbookFacet,
  OTHER_FACET,
  buildFacets,
  facetOf,
  groupSelection,
  matchesSelection,
  vocabularyTags,
} from './facets';
import { Recipes } from './mock/recipes.mock';

const ALL_TAGS = [...new Set(Recipes.flatMap((r) => r.tags))].sort();

/** The tag facets only — the trailing gap facet is not built from tags. */
const tagFacets = (tags: readonly string[]) =>
  buildFacets(tags).filter((f) => f.kind === 'tag');

describe('buildFacets', () => {
  it('groups the real tag list into facets', () => {
    const facets = buildFacets(ALL_TAGS);
    const byId = new Map(facets.map((f) => [f.id, f]));

    expect(byId.get('meal')?.options).toEqual([
      'breakfast',
      'lunch',
      'dinner',
      'appetizer',
      'dessert',
    ]);
    expect(byId.get('cuisine')?.options).toEqual(jasmine.arrayContaining(['italian', 'mexican']));
    expect(byId.get('protein')?.options).toContain('chicken');
    expect(byId.get('protein')?.options).toContain('ground beef');
  });

  it('accounts for every tag in the data, so none becomes unfilterable', () => {
    const covered = tagFacets(ALL_TAGS).flatMap((f) => f.options);
    expect([...covered].sort()).toEqual(ALL_TAGS);
  });

  it('collects anything uncategorised into a trailing Other facet', () => {
    const facets = tagFacets([...ALL_TAGS, 'zzz-brand-new-tag']);
    const other = facets.find((f) => f.id === OTHER_FACET)!;
    // The guard this provides: tags are derived from data, so a new recipe can
    // introduce a tag this file has never heard of. It must still be offered.
    expect(other.options).toContain('zzz-brand-new-tag');
    // Last of the tag facets; the gap facet comes after all of them.
    expect(facets.at(-1)?.id).toBe(OTHER_FACET);
  });

  it("files the church cookbooks' categories under groups, not Other", () => {
    const facets = tagFacets([
      'main dish', 'side dish', 'snack', 'beverage', 'turkey', 'casserole', 'bread',
      'sandwich', 'sauce', 'jam', 'pickles', 'cookies', 'cake', 'bars', 'candy',
      'ice cream', 'microwave', 'canning', 'slow cooker', 'diabetic', 'low calorie',
    ]);
    const byId = new Map(facets.map((f) => [f.id, f.options]));
    expect(byId.get('meal')).toEqual(['main dish', 'side dish', 'snack', 'beverage']);
    expect(byId.get('protein')).toEqual(['turkey']);
    expect(byId.get('dish')).toEqual(['casserole', 'sandwich', 'bread', 'sauce', 'jam', 'pickles']);
    expect(byId.get('sweets')).toEqual(['cake', 'cookies', 'bars', 'candy', 'ice cream']);
    expect(byId.get('method')).toEqual(['canning', 'microwave', 'slow cooker']);
    expect(byId.get('diet')).toEqual(['diabetic', 'low calorie']);
    expect(byId.has(OTHER_FACET)).toBe(false);
  });

  it('files every cuisine in the collection under Cuisine, not Other', () => {
    const cuisines = [
      'american', 'italian', 'mexican', 'french', 'german', 'british', 'eastern european',
      'scandinavian', 'asian', 'chinese', 'japanese', 'korean', 'thai', 'vietnamese', 'indian',
      'mediterranean', 'cajun', 'cuban', 'caribbean', 'latin american', 'unknown',
    ];
    const facets = tagFacets([...cuisines].reverse());
    expect(facets.map((f) => f.id)).toEqual(['cuisine']);
    expect(facets[0].options).toEqual(cuisines);
  });

  it('drops a facet with no matching tags rather than offering an empty menu', () => {
    expect(tagFacets(['italian']).map((f) => f.id)).toEqual(['cuisine']);
  });

  it('offers no tag facets for an empty tag list', () => {
    expect(tagFacets([])).toEqual([]);
  });

  it('is case insensitive about the incoming tags', () => {
    expect(tagFacets(['Italian', 'DINNER']).map((f) => f.id).sort()).toEqual([
      'cuisine',
      'meal',
    ]);
  });

  it('always offers the Needs-work facet, last, whatever the tags are', () => {
    for (const tags of [[], ['italian'], ALL_TAGS]) {
      const facets = buildFacets(tags);
      const last = facets.at(-1)!;
      expect(last.id).toBe(GAP_FACET);
      expect(last.kind).toBe('gap');
      expect(last.options).toEqual([...GAP_OPTIONS]);
    }
  });

  it('marks tag facets as tag facets', () => {
    for (const f of tagFacets(ALL_TAGS)) expect(f.kind).toBe('tag');
  });
});

describe('facetOf', () => {
  it('names the owning facet', () => {
    expect(facetOf('dinner')).toBe('meal');
    expect(facetOf('chicken')).toBe('protein');
    expect(facetOf('italian')).toBe('cuisine');
  });

  it('falls back to the catch-all for an unknown tag', () => {
    expect(facetOf('romantic')).toBe(OTHER_FACET);
    expect(facetOf('never-seen-before')).toBe(OTHER_FACET);
  });
});

describe('groupSelection', () => {
  it('buckets selections by facet', () => {
    const grouped = groupSelection(['dinner', 'lunch', 'italian']);
    expect([...grouped.get('meal')!].sort()).toEqual(['dinner', 'lunch']);
    expect([...grouped.get('cuisine')!]).toEqual(['italian']);
  });

  it('is empty for an empty selection', () => {
    expect(groupSelection([]).size).toBe(0);
  });
});

describe('matchesSelection', () => {
  it('matches everything when nothing is selected', () => {
    expect(matchesSelection(['dinner'], [])).toBe(true);
    expect(matchesSelection([], [])).toBe(true);
  });

  it('widens within a facet — two meals means either meal', () => {
    // The bug this guards: treating every selection as AND, which makes
    // picking two meals return nothing, since no recipe is both.
    expect(matchesSelection(['breakfast'], ['breakfast', 'dessert'])).toBe(true);
    expect(matchesSelection(['dessert'], ['breakfast', 'dessert'])).toBe(true);
    expect(matchesSelection(['dinner'], ['breakfast', 'dessert'])).toBe(false);
  });

  it('narrows across facets — a meal and a cuisine means both', () => {
    expect(matchesSelection(['dinner', 'italian'], ['dinner', 'italian'])).toBe(true);
    expect(matchesSelection(['dinner'], ['dinner', 'italian'])).toBe(false);
    expect(matchesSelection(['italian'], ['dinner', 'italian'])).toBe(false);
  });

  it('combines both rules at once', () => {
    const selected = ['lunch', 'dinner', 'italian'];
    expect(matchesSelection(['dinner', 'italian', 'pasta'], selected)).toBe(true);
    expect(matchesSelection(['lunch', 'italian'], selected)).toBe(true);
    // Right cuisine, wrong meal.
    expect(matchesSelection(['breakfast', 'italian'], selected)).toBe(false);
    // Right meal, wrong cuisine.
    expect(matchesSelection(['dinner', 'mexican'], selected)).toBe(false);
  });

  it('is case insensitive on both sides', () => {
    expect(matchesSelection(['Dinner'], ['dinner'])).toBe(true);
    expect(matchesSelection(['dinner'], ['DINNER'])).toBe(true);
  });

  it('treats catch-all tags as one facet among themselves', () => {
    // 'romantic' and a hypothetical second uncategorised tag share the Other
    // bucket, so selecting both should widen, not narrow to nothing.
    expect(matchesSelection(['romantic'], ['romantic', 'made-up'])).toBe(true);
  });

  it('agrees with the real data', () => {
    const italianDinners = Recipes.filter((r) => matchesSelection(r.tags, ['dinner', 'italian']));
    for (const r of italianDinners) {
      expect(r.tags).toContain('dinner');
      expect(r.tags).toContain('italian');
    }
    expect(italianDinners.length).toBeGreaterThan(0);
  });
});

describe('cookbookFacet', () => {
  it('returns null for one cookbook', () => {
    expect(cookbookFacet([{ id: 'sam', name: "Sam's" }])).toBeNull();
    expect(cookbookFacet([])).toBeNull();
  });

  it('offers one option per cookbook, labelled Cookbook', () => {
    const facet = cookbookFacet([
      { id: 'sam', name: "Sam's" },
      { id: 'Bobs', name: "Bob's" },
    ]);
    expect(facet).toEqual({
      id: COOKBOOK_FACET,
      label: 'Cookbook',
      kind: 'cookbook',
      options: ['sam', 'Bobs'],
    });
  });
});

describe('vocabularyTags', () => {
  it('keeps tags the filters already have, lowercased and once each', () => {
    expect(vocabularyTags(['Dinner', 'italian', 'dinner'])).toEqual(['dinner', 'italian']);
  });

  it('maps what a site calls a thing to the filters’ word for it', () => {
    expect(vocabularyTags(['main course', 'pastas', 'chicken thigh', 'sauces and gravies'])).toEqual([
      'main dish',
      'pasta',
      'chicken',
      'sauce',
    ]);
  });

  it('merges synonyms that land on the same word', () => {
    expect(vocabularyTags(['chicken breast', 'chicken thigh', 'chicken'])).toEqual(['chicken']);
  });

  it('drops tags the filters have no word for', () => {
    expect(vocabularyTags(['heavy cream', 'super bowl', 'stovetop', 'dinner'])).toEqual(['dinner']);
  });

  it('files the new dish and method words', () => {
    expect(vocabularyTags(['stew', 'udon noodle', 'dutch oven'])).toEqual(['stew', 'noodles', 'one pot']);
    expect(facetOf('stew')).toBe('dish');
    expect(facetOf('noodles')).toBe('dish');
    expect(facetOf('one pot')).toBe('method');
  });

  it('reads a site\'s country as the region the filters offer', () => {
    expect(vocabularyTags(['Japanese', 'Irish', 'Polish', 'Brazilian', 'Jamaican', 'Portuguese', 'Austrian'])).toEqual([
      'japanese',
      'british',
      'eastern european',
      'latin american',
      'caribbean',
      'mediterranean',
      'german',
    ]);
  });
});
