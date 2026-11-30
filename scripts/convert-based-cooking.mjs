/**
 * Converts the based.cooking site's recipes (public domain, one Markdown file
 * each under content/) into a cookbook JSON file the API's
 * scripts/import-recipes.js can add.
 *
 * Front matter gives the title and tags; the tags are put in the filters'
 * words (vocabularyTags), so "russian" files under Eastern European and
 * "spanish" under Mediterranean, and a Japanese or Chinese recipe gets the
 * Asian umbrella too. Prep and cook times add up to the card's time; servings
 * become the yield. `## Ingredients` and `## Directions` become ingredients and
 * steps (a `###` heading inside either becomes an ingredient group or a step
 * label); `## Notes` becomes notes. The photo is the site's own, from the
 * repository on GitHub, kept only if it loads.
 *
 * A recipe whose tags name no cuisine takes one from --cuisines, a TSV of
 * `slug<TAB>cuisine` read off the titles by hand (`-` for none offered).
 *
 *     node scripts/convert-based-cooking.mjs <repo>/content --cookbook based-cooking \
 *       --taken slugs.json --cuisines read.tsv --out ~/Desktop/based-cooking.json
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { UNDER_ASIAN, answersWithImage, ingredientsOf, loadAppCode, pool, readTaken, uniqueSlug } from './lib/app-code.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cookbook: { type: 'string' },
    taken: { type: 'string' },
    cuisines: { type: 'string' },
    out: { type: 'string' },
  },
});

const CUISINES = [
  'american', 'italian', 'mexican', 'french', 'german', 'british', 'eastern european', 'scandinavian',
  'asian', 'chinese', 'japanese', 'korean', 'thai', 'vietnamese', 'indian', 'mediterranean', 'cajun',
  'cuban', 'caribbean', 'latin american',
];

const PHOTOS = 'https://raw.githubusercontent.com/lukesmithxyz/based.cooking/master/static';
const SITE = 'https://based.cooking';

/** "15 min", "1 hour", "1 hr 30 min", "20-30 min" → [low, high] minutes, or null. */
function minutes(text) {
  const t = text.toLowerCase().replace(/~/g, '-');
  const range = /(\d+)\s*-\s*(\d+)\s*(min|hour|hr|h)/.exec(t);
  if (range) {
    const k = range[3].startsWith('m') ? 1 : 60;
    return [Number(range[1]) * k, Number(range[2]) * k];
  }
  let total = 0;
  let found = false;
  for (const [, n, unit] of t.matchAll(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h\b|minutes?|mins?|m\b)/g)) {
    total += Number(n) * (unit.startsWith('h') ? 60 : 1);
    found = true;
  }
  return found ? [total, total] : null;
}

function format(m) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} hr ${rest} min` : `${h} hr`;
}

/** Prep plus cook, as the card shows it: "35 min", "1 hr–1 hr 15 min". */
function timeOf(prep, cook) {
  const parts = [prep, cook].map((p) => (p ? minutes(p) : null)).filter(Boolean);
  if (parts.length === 0) return '';
  const low = parts.reduce((n, p) => n + p[0], 0);
  const high = parts.reduce((n, p) => n + p[1], 0);
  return low === high ? format(low) : `${format(low)}–${format(high)}`;
}

/** The lines of each `## ` section, by lowercase heading. */
function sections(body) {
  const out = {};
  let current = null;
  for (const line of body.split('\n')) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      current = h2[1].toLowerCase();
      out[current] = [];
    } else if (current) {
      out[current].push(line);
    }
  }
  return out;
}

const bullet = (line) => /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)?.[1].trim();
const plain = (text) =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

async function main() {
  const [input] = positionals;
  if (!input || !args.cookbook || !args.out) {
    console.error('Usage: node scripts/convert-based-cooking.mjs <content dir> --cookbook <id> --out <file> [--taken <slugs.json>]');
    process.exitCode = 1;
    return;
  }
  const { parseIngredient, slugify, vocabularyTags } = await loadAppCode();
  const taken = await readTaken(args.taken);
  const read = new Map(
    args.cuisines
      ? (await readFile(resolve(args.cuisines), 'utf8'))
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => l.split('\t').map((s) => s.trim()))
      : [],
  );
  const files = (await readdir(resolve(input))).filter((f) => f.endsWith('.md') && f !== '_index.md').sort();

  const recipes = [];
  const photos = [];
  for (const file of files) {
    const text = await readFile(join(resolve(input), file), 'utf8');
    const front = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    const meta = front ? front[1] : '';
    const body = front ? text.slice(front[0].length) : text;
    const title = plain((/^title:\s*["']?(.*?)["']?\s*$/m.exec(meta) || [])[1] || file.replace(/\.md$/, ''));
    const tagList = ((/^tags:\s*\[(.*)\]/m.exec(meta) || [])[1] || '')
      .split(',')
      .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);

    const prep = (/Prep time:\s*(.+)$/m.exec(body) || [])[1];
    const cook = (/Cook time:\s*(.+)$/m.exec(body) || [])[1];
    const serves = (/Servings:\s*(\d+)/m.exec(body) || [])[1];
    const image = (/!\[[^\]]*\]\((\/[^)\s]+)\)/.exec(body) || [])[1];

    const parts = sections(body);
    const ingredientLines = [];
    for (const line of parts['ingredients'] ?? []) {
      const sub = /^#{3,}\s+(.+?)\s*$/.exec(line);
      if (sub) ingredientLines.push(`${plain(sub[1])}:`);
      else if (bullet(line)) ingredientLines.push(plain(bullet(line)));
    }
    const steps = [];
    let label = '';
    for (const line of parts['directions'] ?? []) {
      const sub = /^#{3,}\s+(.+?)\s*$/.exec(line);
      if (sub) {
        label = plain(sub[1]).replace(/\s*\(.*\)$/, '');
        continue;
      }
      const step = bullet(line) ?? (line.trim() && !line.startsWith('#') ? line.trim() : '');
      if (!step) continue;
      steps.push(label ? `${label}: ${plain(step)}` : plain(step));
      label = '';
    }
    const notes = [...(parts['notes'] ?? []), ...(parts['note'] ?? [])].map((l) => plain(bullet(l) ?? l)).filter(Boolean);

    const tags = vocabularyTags(tagList);
    const slug = uniqueSlug(title, taken, slugify);
    const named = read.get(slug);
    if (!tags.some((t) => CUISINES.includes(t)) && named && CUISINES.includes(named)) tags.push(named);
    if (tags.some((t) => UNDER_ASIAN.includes(t)) && !tags.includes('asian')) tags.push('asian');

    recipes.push({
      slug,
      title,
      subtitle: 'From based.cooking',
      tags,
      time: timeOf(prep, cook),
      servings: serves ? Number(serves) : 4,
      cooked: 0,
      blurb: '',
      desc: '',
      ingredients: ingredientsOf(ingredientLines, parseIngredient),
      steps,
      notes,
      sourceUrl: `${SITE}/${file.replace(/\.md$/, '')}/`,
      cookbooks: [args.cookbook],
    });
    photos.push(image ? `${PHOTOS}${image.split('/').map(encodeURIComponent).join('/')}` : undefined);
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
  const cuisine = recipes.filter((r) => r.tags.some((t) => CUISINES.includes(t))).length;
  console.log(`${recipes.length} recipes written to ${args.out}; ${kept} of ${photos.filter(Boolean).length} photos load; ${cuisine} have a cuisine.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
