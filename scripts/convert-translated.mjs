/**
 * Converts recipes translated into structured English (JSONL, one recipe a
 * line: file, title, original_title, description, servings, time, ingredients,
 * steps, notes, cuisine, image) into a cookbook JSON file the API's
 * scripts/import-recipes.js can add.
 *
 * Made for the Chinese collections translated on 2026-11-30 (HowToCook,
 * CookLikeHOC). The title keeps the original after the English one, so either
 * finds it: "Mapo Tofu (麻婆豆腐)". Ingredient lines go through the app's own
 * parseIngredient; a line ending in a colon heads a group. The cuisine becomes
 * its tag (with the Asian umbrella for the East and Southeast Asian ones). An
 * image path is read relative to the recipe's file and served from the
 * repository on GitHub (--raw), kept only if it loads; the recipe links to its
 * page there (--page).
 *
 *     node scripts/convert-translated.mjs a.jsonl b.jsonl --cookbook howtocook \
 *       --subtitle "From HowToCook" --raw https://raw.githubusercontent.com/Anduin2017/HowToCook/master \
 *       --page https://github.com/Anduin2017/HowToCook/blob/master --taken slugs.json --out ~/Desktop/howtocook.json
 */
import { readFile, writeFile } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { UNDER_ASIAN, answersWithImage, ingredientsOf, loadAppCode, pool, readTaken, uniqueSlug } from './lib/app-code.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cookbook: { type: 'string' },
    subtitle: { type: 'string' },
    raw: { type: 'string' },
    page: { type: 'string' },
    taken: { type: 'string' },
    out: { type: 'string' },
  },
});

const CUISINES = [
  'american', 'italian', 'mexican', 'french', 'german', 'british', 'eastern european', 'scandinavian',
  'asian', 'chinese', 'japanese', 'korean', 'thai', 'vietnamese', 'indian', 'mediterranean', 'cajun',
  'cuban', 'caribbean', 'latin american',
];

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');
const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const list = (value) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

async function main() {
  if (positionals.length === 0 || !args.cookbook || !args.out) {
    console.error('Usage: node scripts/convert-translated.mjs <file.jsonl>… --cookbook <id> --out <file> [--subtitle …] [--raw …] [--page …] [--taken …]');
    process.exitCode = 1;
    return;
  }
  const { parseIngredient, slugify } = await loadAppCode();
  const taken = await readTaken(args.taken);

  const rows = [];
  const problems = [];
  for (const file of positionals) {
    const lines = (await readFile(resolve(file), 'utf8')).split('\n').filter((l) => l.trim());
    lines.forEach((line, i) => {
      try {
        rows.push(JSON.parse(line));
      } catch {
        problems.push(`${file}:${i + 1} is not JSON`);
      }
    });
  }

  const recipes = [];
  const photos = [];
  for (const row of rows) {
    const english = text(row.title);
    const original = text(row.original_title);
    const ingredients = ingredientsOf(list(row.ingredients), parseIngredient);
    const steps = list(row.steps);
    if (!english || (ingredients.length === 0 && steps.length === 0)) {
      problems.push(`${row.file}: no title, or neither ingredients nor steps`);
      continue;
    }
    const title = original && original !== english ? `${english} (${original})` : english;
    const cuisine = text(row.cuisine).toLowerCase();
    const tags = CUISINES.includes(cuisine) ? [cuisine] : [];
    if (UNDER_ASIAN.includes(cuisine)) tags.push('asian');

    const recipe = {
      slug: uniqueSlug(english, taken, slugify),
      title,
      ...(args.subtitle ? { subtitle: args.subtitle } : {}),
      tags,
      time: text(row.time),
      servings: Number.isInteger(row.servings) && row.servings > 0 ? row.servings : 4,
      cooked: 0,
      blurb: '',
      desc: text(row.description),
      ingredients,
      steps,
      notes: list(row.notes),
      ...(args.page && row.file ? { sourceUrl: `${args.page}/${encodePath(row.file)}` } : {}),
      cookbooks: [args.cookbook],
    };
    recipes.push(recipe);
    const image = text(row.image);
    photos.push(
      args.raw && image && !/^https?:/.test(image)
        ? `${args.raw}/${encodePath(posix.normalize(posix.join(posix.dirname(row.file), image.replace(/^<|>$/g, ''))))}`
        : /^https?:/.test(image)
          ? image
          : undefined,
    );
  }

  const checked = await pool(photos, 12, (url) => (url ? answersWithImage(url) : false));
  let kept = 0;
  checked.forEach((ok, i) => {
    if (ok) {
      recipes[i].photo = photos[i];
      kept++;
    }
  });

  await writeFile(resolve(args.out), JSON.stringify(recipes, null, 1));
  const counts = {};
  for (const r of recipes) for (const t of r.tags) counts[t] = (counts[t] || 0) + 1;
  console.log(`${rows.length} read; ${recipes.length} recipes written to ${args.out}; ${kept} of ${photos.filter(Boolean).length} photos load.`);
  console.log(`Cuisines: ${Object.entries(counts).map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}`);
  if (problems.length > 0) console.log(`Left out or unreadable (${problems.length}):\n  ${problems.join('\n  ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
