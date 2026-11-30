import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DEFAULT_COOKBOOK_ID } from './model/cookbooks.model';
import { LibraryQuery } from './model/library.model';
import { Recipe } from './model/recipes.model';
import { HttpRecipeRepository, RecipeRepository, provideHttpRecipes } from './recipe-repository';
import { Storage } from './storage';

const URL = '/api/recipes';
const LIBRARY = '/api/library';

function draft(slug: string, title = 'A Recipe'): Recipe {
  return {
    slug,
    title,
    tags: ['dinner'],
    time: '20 min',
    servings: 2,
    cooked: 0,
    blurb: 'A test recipe.',
    desc: '',
    ingredients: [{ qty: 1, unit: 'cup', name: 'water', aisle: 'pantry' }],
    steps: ['Boil it.'],
    notes: [],
    cookbooks: [DEFAULT_COOKBOOK_ID],
  };
}

describe('HttpRecipeRepository', () => {
  let repo: RecipeRepository;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideHttpRecipes()],
    });
    repo = TestBed.inject(RecipeRepository);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('resolves to the concrete Http implementation, writable in development', () => {
    expect(repo).toBeInstanceOf(HttpRecipeRepository);
    expect(repo.writable).toBe(true);
  });

  it('gets one recipe, archived included when writable, backfilling cookbooks', async () => {
    const { cookbooks, ...legacy } = draft('a b');
    const result = repo.get('a b');
    httpMock
      .expectOne({ method: 'GET', url: `${URL}/a%20b?includeArchived=true` })
      .flush(legacy);
    expect((await result)!.cookbooks).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('gets null for an unknown slug', async () => {
    const result = repo.get('gone');
    httpMock
      .expectOne(`${URL}/gone?includeArchived=true`)
      .flush({ message: 'No such recipe.' }, { status: 404, statusText: 'Not Found' });
    expect(await result).toBeNull();
  });

  /** Answers the one GET /library request with these recipes. */
  function answerPage(items: unknown[], extra: Record<string, unknown> = {}): void {
    httpMock
      .expectOne((req) => req.method === 'GET' && req.url === LIBRARY)
      .flush({ items, total: items.length, page: 1, pageSize: 48, ...extra });
  }

  const QUESTION: LibraryQuery = {
    q: '',
    have: '',
    tagGroups: [],
    cookbooks: [],
    gaps: [],
    favorites: false,
    sort: 'default',
    page: 1,
    pageSize: 48,
  };

  it('asks GET /library for one page of the question, leaving empty filters off', async () => {
    const result = repo.query({
      ...QUESTION,
      q: '  feta ',
      tagGroups: [['dinner', 'lunch'], ['thai']],
      cookbooks: ['sams-cookbook', ''],
      gaps: ['photo'],
      favorites: true,
      page: 3,
    });
    const req = httpMock.expectOne((r) => r.url === LIBRARY);
    const params = req.request.params;
    expect(params.get('q')).toBe('feta');
    expect(params.has('have')).toBe(false);
    expect(params.getAll('tag')).toEqual(['dinner|lunch', 'thai']);
    // The empty cookbook is "filed in no cookbook", so it is sent, not dropped.
    expect(params.getAll('cookbook')).toEqual(['sams-cookbook', '']);
    expect(params.getAll('gap')).toEqual(['photo']);
    expect(params.get('favorites')).toBe('true');
    expect(params.get('sort')).toBe('default');
    expect(params.get('page')).toBe('3');
    expect(params.get('pageSize')).toBe('48');
    req.flush({ items: [draft('a')], total: 97, page: 3, pageSize: 48 });
    expect(await result).toEqual({ items: [draft('a')], total: 97, page: 3, pageSize: 48 });
  });

  it('sends a have list as have, untouched, and passes the coverage through', async () => {
    const result = repo.query({ ...QUESTION, have: 'chicken, rice' });
    const req = httpMock.expectOne((r) => r.url === LIBRARY);
    expect(req.request.params.get('have')).toBe('chicken, rice');
    expect(req.request.params.has('q')).toBe(false);
    const coverage = { a: { covered: 1, total: 2, ratio: 0.5 } };
    req.flush({ items: [draft('a')], total: 1, page: 1, pageSize: 48, coverage });
    expect((await result).coverage).toEqual(coverage);
  });

  it('drops a malformed recipe from a page rather than letting it reach a screen', async () => {
    const result = repo.query(QUESTION);
    answerPage([draft('good'), { slug: 'bad', title: 'No arrays here' }, { title: 'no slug' }]);
    // A recipe missing its ingredients array would throw on render.
    expect((await result).items.map((r) => r.slug)).toEqual(['good']);
  });

  it('drops a record without ingredients', async () => {
    const { ingredients, ...noIngredients } = draft('hollow');
    const result = repo.query(QUESTION);
    answerPage([noIngredients]);
    expect((await result).items).toEqual([]);
  });

  it('files a recipe without cookbooks into the default cookbook', async () => {
    const { cookbooks, ...legacy } = draft('pre-cookbooks');
    const result = repo.query(QUESTION);
    answerPage([legacy]);
    expect((await result).items[0].cookbooks).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('keeps a deliberately unfiled recipe unfiled', async () => {
    // An empty array is a decision, not an absence: treating it as missing would
    // make unfiling a recipe silently undo itself on the next load.
    const result = repo.query(QUESTION);
    answerPage([{ ...draft('unfiled'), cookbooks: [] }]);
    expect((await result).items[0].cookbooks).toEqual([]);
  });

  it('keeps a recipe filed in several cookbooks in all of them', async () => {
    const result = repo.query(QUESTION);
    answerPage([{ ...draft('shared'), cookbooks: ['sams-cookbook', 'grandmas'] }]);
    expect((await result).items[0].cookbooks).toEqual(['sams-cookbook', 'grandmas']);
  });

  it('normalises a cookbooks value that is not an array', async () => {
    const result = repo.query(QUESTION);
    answerPage([{ ...draft('corrupt'), cookbooks: 'sams-cookbook' }]);
    // Normalised rather than dropped: the recipe itself is fine, and a string
    // here would break every consumer that expects to iterate.
    expect((await result).items[0].cookbooks).toEqual([DEFAULT_COOKBOOK_ID]);
  });

  it('rejects a page that fails', async () => {
    const result = repo.query(QUESTION);
    httpMock
      .expectOne((r) => r.url === LIBRARY)
      .flush({ message: 'boom' }, { status: 500, statusText: 'Server Error' });
    await expectAsync(result).toBeRejected();
  });

  it('reads the summary from GET /library/summary, for every recipe or for a shelf', async () => {
    const summary = { total: 1, tags: ['dinner'], tagCounts: { dinner: 1 }, gaps: {}, unfiled: 0, favorites: 0, cookbooks: {} };
    const result = repo.summary([]);
    httpMock.expectOne({ method: 'GET', url: `${LIBRARY}/summary` }).flush(summary);
    expect(await result).toEqual(summary);

    const shelf = repo.summary(['sams-cookbook']);
    const req = httpMock.expectOne((r) => r.url === `${LIBRARY}/summary`);
    expect(req.request.params.getAll('cookbook')).toEqual(['sams-cookbook']);
    req.flush(summary);
    await shelf;
  });

  it('asks /library/surprise with the filters, and reads a 404 as nothing to pick', async () => {
    const picked = repo.surprise({ ...QUESTION, tagGroups: [['dessert']] });
    const req = httpMock.expectOne((r) => r.url === `${LIBRARY}/surprise`);
    expect(req.request.params.getAll('tag')).toEqual(['dessert']);
    expect(req.request.params.has('page')).toBe(false);
    req.flush(draft('pie'));
    expect((await picked)!.slug).toBe('pie');

    const none = repo.surprise(QUESTION);
    httpMock
      .expectOne((r) => r.url === `${LIBRARY}/surprise`)
      .flush({ message: 'Nothing to pick from.' }, { status: 404, statusText: 'Not Found' });
    expect(await none).toBeNull();
  });

  it('looks up a repeat by title and address', async () => {
    const result = repo.lookup('Pie', 'https://x.com/pie');
    const req = httpMock.expectOne((r) => r.url === `${LIBRARY}/lookup`);
    expect(req.request.params.get('title')).toBe('Pie');
    expect(req.request.params.get('sourceUrl')).toBe('https://x.com/pie');
    req.flush({ recipe: draft('pie', 'Pie'), samePage: true });
    expect(await result).toEqual({ recipe: draft('pie', 'Pie'), samePage: true });

    const none = repo.lookup('Nothing', '');
    httpMock.expectOne((r) => r.url === `${LIBRARY}/lookup`).flush(null);
    expect(await none).toBeNull();
  });

  it('gets recipes by slug, 200 at a time', async () => {
    const slugs = Array.from({ length: 201 }, (_, i) => `r${i}`);
    const result = repo.getMany(slugs);
    const first = httpMock.expectOne((r) => r.url === URL && r.params.getAll('slug')?.length === 200);
    first.flush([draft('r0')]);
    // The second batch goes once the first has answered.
    await Promise.resolve();
    await new Promise((r) => setTimeout(r));
    const second = httpMock.expectOne((r) => r.url === URL && r.params.getAll('slug')?.length === 1);
    expect(second.request.params.getAll('slug')).toEqual(['r200']);
    second.flush([draft('r200'), { slug: 'bad' }]);
    expect((await result).map((r) => r.slug)).toEqual(['r0', 'r200']);
  });

  it("gets one cookbook's recipes", async () => {
    const result = repo.inCookbook('sams-cookbook');
    const req = httpMock.expectOne((r) => r.url === URL);
    expect(req.request.params.get('cookbook')).toBe('sams-cookbook');
    req.flush([draft('a')]);
    expect((await result).map((r) => r.slug)).toEqual(['a']);
  });

  it('rejects a cookbook too big to send at once', async () => {
    const result = repo.inCookbook('imports');
    httpMock
      .expectOne((r) => r.url === URL)
      .flush({ message: 'too many' }, { status: 413, statusText: 'Payload Too Large' });
    await expectAsync(result).toBeRejected();
  });

  it('creates with POST /recipes?suffix=true and resolves to the response, slug as stored', async () => {
    const r = draft('weeknight-dal');
    const result = repo.create(r);
    const req = httpMock.expectOne({ method: 'POST', url: `${URL}?suffix=true` });
    expect(req.request.body).toEqual(r);
    req.flush({ ...r, slug: 'weeknight-dal-2' }, { status: 201, statusText: 'Created' });
    expect((await result).slug).toBe('weeknight-dal-2');
  });

  it('rejects a create that conflicts, carrying the status', async () => {
    const result = repo.create(draft('weeknight-dal'));
    httpMock.expectOne(`${URL}?suffix=true`).flush({ message: 'exists' }, { status: 409, statusText: 'Conflict' });
    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect((error as HttpErrorResponse).status).toBe(409);
  });

  it('updates with PUT /recipes/:slug', async () => {
    const r = draft('weeknight-dal', 'Renamed');
    const result = repo.update(r);
    const req = httpMock.expectOne({ method: 'PUT', url: `${URL}/weeknight-dal` });
    expect(req.request.body).toEqual(r);
    req.flush(r);
    expect(await result).toEqual(r);
  });

  it('resolves an update of a missing recipe to null', async () => {
    const result = repo.update(draft('nope'));
    httpMock
      .expectOne(`${URL}/nope`)
      .flush({ message: 'not found' }, { status: 404, statusText: 'Not Found' });
    expect(await result).toBeNull();
  });

  it('rejects an update that is forbidden', async () => {
    const result = repo.update(draft('a'));
    httpMock
      .expectOne(`${URL}/a`)
      .flush({ message: 'no' }, { status: 403, statusText: 'Forbidden' });
    await expectAsync(result).toBeRejected();
  });

  it('removes with DELETE /recipes/:slug, true on 204', async () => {
    const result = repo.remove('weeknight-dal');
    httpMock
      .expectOne({ method: 'DELETE', url: `${URL}/weeknight-dal` })
      .flush(null, { status: 204, statusText: 'No Content' });
    expect(await result).toBe(true);
  });

  it('resolves a remove of a missing recipe to false', async () => {
    const result = repo.remove('nope');
    httpMock
      .expectOne(`${URL}/nope`)
      .flush({ message: 'not found' }, { status: 404, statusText: 'Not Found' });
    expect(await result).toBe(false);
  });

  it('rejects a remove that is forbidden', async () => {
    const result = repo.remove('a');
    httpMock
      .expectOne(`${URL}/a`)
      .flush({ message: 'no' }, { status: 403, statusText: 'Forbidden' });
    await expectAsync(result).toBeRejected();
  });

  it('URL-encodes the slug', async () => {
    const result = repo.remove('vanilla-crème brûlée');
    httpMock
      .expectOne({ method: 'DELETE', url: `${URL}/${encodeURIComponent('vanilla-crème brûlée')}` })
      .flush(null, { status: 204, statusText: 'No Content' });
    expect(await result).toBe(true);
  });

  describe('addNote', () => {
    it('sends the device header with a note', async () => {
      localStorage.setItem('cookbook.deviceKey', JSON.stringify('sesame'));
      // A fresh injector picks the stored key up.
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideHttpRecipes()],
      });
      const r = TestBed.inject(RecipeRepository);
      const mock = TestBed.inject(HttpTestingController);
      const result = r.addNote('a b', 'less salt');
      const req = mock.expectOne({ method: 'POST', url: `${URL}/a%20b/notes` });
      expect(req.request.body).toEqual({ note: 'less salt' });
      expect(req.request.headers.get('x-device-key')).toBe('sesame');
      req.flush({ ...draft('a b'), notes: ['less salt'] });
      expect((await result)?.notes).toEqual(['less salt']);
      mock.verify();
      localStorage.removeItem('cookbook.deviceKey');
    });

    it('gives null on a 404', async () => {
      const result = repo.addNote('gone', 'x');
      httpMock.expectOne(`${URL}/gone/notes`).flush({}, { status: 404, statusText: 'Not Found' });
      expect(await result).toBeNull();
    });
  });

  describe('markCooked', () => {
    it('posts an empty body with the device header', async () => {
      localStorage.setItem('cookbook.deviceKey', JSON.stringify('sesame'));
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideHttpRecipes()],
      });
      const r = TestBed.inject(RecipeRepository);
      const mock = TestBed.inject(HttpTestingController);
      const result = r.markCooked('a b');
      const req = mock.expectOne({ method: 'POST', url: `${URL}/a%20b/cooked` });
      expect(req.request.body).toEqual({});
      expect(req.request.headers.get('x-device-key')).toBe('sesame');
      req.flush({ ...draft('a b'), cooked: 3, lastCooked: '2026-11-02T10:00:00.000Z' });
      expect((await result)?.cooked).toBe(3);
      mock.verify();
      localStorage.removeItem('cookbook.deviceKey');
    });

    it('gives null on a 404', async () => {
      const result = repo.markCooked('gone');
      httpMock.expectOne(`${URL}/gone/cooked`).flush({}, { status: 404, statusText: 'Not Found' });
      expect(await result).toBeNull();
    });
  });
  describe('setFavorite', () => {
    it('puts a boolean with the device header', async () => {
      localStorage.setItem('cookbook.deviceKey', JSON.stringify('sesame'));
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideHttpRecipes()],
      });
      const r = TestBed.inject(RecipeRepository);
      const mock = TestBed.inject(HttpTestingController);
      const result = r.setFavorite('a b', true);
      const req = mock.expectOne({ method: 'PUT', url: `${URL}/a%20b/favorite` });
      expect(req.request.body).toEqual({ favorite: true });
      expect(req.request.headers.get('x-device-key')).toBe('sesame');
      req.flush({ ...draft('a b'), favorite: true });
      expect((await result)?.favorite).toBeTrue();
      mock.verify();
      localStorage.removeItem('cookbook.deviceKey');
    });

    it('gives null on a 404', async () => {
      const result = repo.setFavorite('gone', false);
      const req = httpMock.expectOne({ method: 'PUT', url: `${URL}/gone/favorite` });
      expect(req.request.body).toEqual({ favorite: false });
      req.flush({}, { status: 404, statusText: 'Not Found' });
      expect(await result).toBeNull();
    });
  });
});

describe('HttpRecipeRepository and the passcode', () => {
  let httpMock: HttpTestingController;

  function setup(passcode: string): RecipeRepository {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideHttpRecipes()],
    });
    // Unlocked before the repository (and the device store it reads) exist.
    if (passcode) TestBed.inject(Storage).write('cookbook.deviceKey', passcode);
    httpMock = TestBed.inject(HttpTestingController);
    return TestBed.inject(RecipeRepository);
  }

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  const reads = (repo: RecipeRepository) => [
    repo.query({ q: '', have: '', tagGroups: [], cookbooks: [], gaps: [], favorites: false, sort: 'default', page: 1, pageSize: 48 }),
    repo.summary([]),
    repo.surprise({ q: '', have: '', tagGroups: [], cookbooks: [], gaps: [], favorites: false }),
    repo.lookup('Pie', ''),
    repo.getMany(['a']),
    repo.inCookbook('allrecipes'),
    repo.get('a'),
  ];

  it('sends it on every read once unlocked, so the private cookbooks are shown', () => {
    const repo = setup('1234');
    reads(repo).forEach((p) => p.catch(() => undefined));
    const requests = httpMock.match(() => true);
    expect(requests.length).toBe(7);
    for (const req of requests) expect(req.request.headers.get('x-device-key')).toBe('1234');
    for (const req of requests) req.flush(null, { status: 404, statusText: 'Not Found' });
  });

  it('sends nothing from a locked device', () => {
    const repo = setup('');
    reads(repo).forEach((p) => p.catch(() => undefined));
    const requests = httpMock.match(() => true);
    for (const req of requests) expect(req.request.headers.has('x-device-key')).toBe(false);
    for (const req of requests) req.flush(null, { status: 404, statusText: 'Not Found' });
  });
});
