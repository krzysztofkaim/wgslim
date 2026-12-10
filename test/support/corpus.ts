import { existsSync, readdirSync, readFileSync } from 'node:fs';

export interface Shader {
  name: string;
  source: string;
}
const directory = new URL('../corpus/files/', import.meta.url);

/** The downloaded corpus without duplicates, or nothing when `npm run corpus` has not been run. */
export function corpus(): Shader[] {
  if (!existsSync(directory)) return [];
  const seen = new Set<string>();
  return readdirSync(directory)
    .sort()
    .map((name) => ({
      name,
      source: readFileSync(new URL(encodeURIComponent(name), directory), 'utf8'),
    }))
    .filter(({ source }) => !seen.has(source) && seen.add(source));
}
