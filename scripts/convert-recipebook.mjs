/**
 * Converts a dpapathanasiou/recipes archive (one JSON file per recipe, written
 * by the recipebook scraper) into a cookbook JSON file the API's
 * scripts/import-recipes.js can add.
 *
 * Each recipe is read the way a pasted link is read on the Add recipe page:
 * ingredient lines go through the app's own parseIngredient, tags are put in
 * the filters' words by vocabularyTags (anything else is dropped), the credit
 * is "From <site>", and time and servings are left at the form's defaults
 * because the archive has neither. A line ending in a colon ("Filling:") heads
 * the ingredients after it, as a named group does on a page.
 *
 * Slugs come from the title, made unique against --taken (every slug already in
 * Mongo, archived included) and against each other with -2, -3, … as the app's
 * uniqueSlug does. A recipe with neither ingredients nor steps is left out.
 * Photos are checked over the network: only a URL that answers with an image is
 * kept, so a dead link never becomes a broken picture.
 *
 *     node scripts/convert-recipebook.mjs <archive>/index \
 *       --cookbook imports-11-30-26 --taken slugs.json --out ~/Desktop/imports-11-30-26.json
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cookbook: { type: 'string' },
    taken: { type: 'string' },
    out: { type: 'string' },
    // Skips the photo check, for a quick look at the rest.
    'no-photos': { type: 'boolean', default: false },
  },
});

/** The parser, slugify and tag vocabulary straight from the app's TypeScript. */
async function loadAppCode() {
  const result = await build({
    stdin: {
      contents: [
        "export { parseIngredient } from './src/app/core/ingredient-parser';",
        "export { slugify } from './src/app/core/recipe-text';",
        "export { vocabularyTags } from './src/app/core/facets';",
      ].join('\n'),
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

/** create-recipe's SITE_NAMES for these sites, plus the one it lacks. */
const SITE_NAMES = {
  'allrecipes.com': 'Allrecipes',
  'epicurious.com': 'Epicurious',
  'foodnetwork.com': 'Food Network',
  'williams-sonoma.com': 'Williams Sonoma',
};

function siteName(url) {
  const host = new URL(url).host.replace(/^www\./, '').toLowerCase();
  return SITE_NAMES[host] ?? host;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', reg: '®', trade: '™', copy: '©', deg: '°' };

/** Decodes the HTML entities the scraper left in, and collapses whitespace. */
function clean(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Filling:" heads the lines after it; "Ingredients:" says nothing worth a heading. */
const HEADING = /^(?!\d)(.{1,50}):$/;
const PLAIN_GROUPS = /^(ingredients?|main|for the (recipe|dish))$/i;

function ingredientsOf(lines, parseIngredient) {
  const out = [];
  let group;
  for (const raw of lines) {
    const line = clean(raw);
    if (!line) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      const name = heading[1].trim();
      group = PLAIN_GROUPS.test(name) ? undefined : name;
      continue;
    }
    const { qty, unit, name, aisle } = parseIngredient(line);
    out.push(group ? { qty, unit, name, aisle, group } : { qty, unit, name, aisle });
  }
  return out;
}

/**
 * The photo URL worth checking, or undefined. Allrecipes' og-default.png is its
 * "no photo" placeholder; its 560x315 crops are refused, the original is not;
 * and Meredith's resizer wraps the original, which is fetched directly instead.
 */
function photoCandidate(image) {
  if (!image) return undefined;
  let url;
  try {
    url = new URL(image);
  } catch {
    return undefined;
  }
  if (url.pathname.endsWith('/og-default.png')) return undefined;
  if (url.host === 'imagesvc.meredithcorp.io' && url.searchParams.get('url')) {
    return photoCandidate(url.searchParams.get('url'));
  }
  if (url.host === 'images.media-allrecipes.com') {
    url.pathname = url.pathname.replace(/^\/userphotos\/\d+x\d+\//, '/userphotos/');
  }
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
}

async function answersWithImage(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    await res.body?.cancel();
    return res.ok && (res.headers.get('content-type') ?? '').startsWith('image/');
  } catch {
    return false;
  }
}

/** Runs fn over items, `width` at a time. */
async function pool(items, width, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

async function jsonFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => join(e.parentPath ?? e.path, e.name))
    .sort();
}

async function main() {
  const [input] = positionals;
  if (!input || !args.cookbook || !args.out) {
    console.error('Usage: node scripts/convert-recipebook.mjs <dir> --cookbook <id> --out <file> [--taken <slugs.json>]');
    process.exitCode = 1;
    return;
  }

  const { parseIngredient, slugify, vocabularyTags } = await loadAppCode();
  const taken = new Set(args.taken ? JSON.parse(await readFile(args.taken, 'utf8')) : []);
  const before = taken.size;

  const files = await jsonFiles(resolve(input));
  const recipes = [];
  const photos = [];
  let empty = 0;
  let renamed = 0;

  for (const file of files) {
    const source = JSON.parse(await readFile(file, 'utf8'));
    const ingredients = ingredientsOf(source.ingredients ?? [], parseIngredient);
    const steps = (source.directions ?? []).map(clean).filter(Boolean);
    if (ingredients.length === 0 && steps.length === 0) {
      empty++;
      continue;
    }

    const title = clean(source.title) || 'Untitled';
    const base = slugify(title) || 'untitled';
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    if (slug !== base) renamed++;
    taken.add(slug);

    recipes.push({
      slug,
      title,
      subtitle: `From ${siteName(source.url)}`,
      tags: vocabularyTags(source.tags ?? []),
      time: '',
      servings: 4,
      cooked: 0,
      blurb: '',
      desc: '',
      ingredients,
      steps,
      notes: [],
      sourceUrl: source.url,
      cookbooks: [args.cookbook],
    });
    photos.push(photoCandidate(source.image));
  }

  let kept = 0;
  const offered = photos.filter(Boolean).length;
  if (!args['no-photos']) {
    const checked = await pool(photos, 16, (url) => (url ? answersWithImage(url) : false));
    checked.forEach((ok, i) => {
      if (ok) {
        recipes[i].photo = photos[i];
        kept++;
      }
    });
  }

  await writeFile(resolve(args.out), JSON.stringify(recipes));
  console.log(`${files.length} files read; ${recipes.length} recipes written to ${args.out}.`);
  console.log(`${empty} left out with neither ingredients nor steps.`);
  console.log(`${renamed} slugs given a -n suffix (${before} taken beforehand).`);
  console.log(`Photos: ${kept} of ${offered} answered with an image${args['no-photos'] ? ' (not checked)' : ''}.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
