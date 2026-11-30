/**
 * The app's own reading of a recipe, for the import scripts: parseIngredient,
 * slugify and vocabularyTags compiled straight from src/app/core, so an import
 * reads ingredients and tags exactly as the Add recipe page does.
 */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export async function loadAppCode() {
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

/** The East and Southeast Asian cuisines, which also carry the `asian` umbrella. */
export const UNDER_ASIAN = ['chinese', 'korean', 'thai', 'japanese', 'vietnamese'];

/** "Filling:" heads the lines after it; "Ingredients:" says nothing worth a heading. */
const HEADING = /^(?!\d)(.{1,50}):$/;
const PLAIN_GROUPS = /^(ingredients?|main|for the (recipe|dish))$/i;

/** Ingredient lines to the app's Ingredient, with a colon-ended line heading a group. */
export function ingredientsOf(lines, parseIngredient) {
  const out = [];
  let group;
  for (const raw of lines) {
    // "~150g bacon": an approximate amount is still the amount.
    const line = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/^(~|approx\.?|about)\s*(?=\d)/i, '');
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

/** A slug from the title, made unique against `taken` with -2, -3, … as the app does. */
export function uniqueSlug(title, taken, slugify) {
  const base = slugify(title) || 'untitled';
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}

/** Every slug already in Mongo, as `[...]` JSON, so new ones never clash. */
export async function readTaken(file) {
  return new Set(file ? JSON.parse(await readFile(file, 'utf8')) : []);
}

/** True when the URL answers with an image. */
export async function answersWithImage(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    await res.body?.cancel();
    return res.ok && (res.headers.get('content-type') ?? '').startsWith('image/');
  } catch {
    return false;
  }
}

/** Runs fn over items, `width` at a time. */
export async function pool(items, width, fn) {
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
