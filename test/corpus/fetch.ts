/**
 * Downloads the corpus: public, openly licensed WGSL pinned by commit in manifest.json. The files stay
 * out of the repository and out of the package; they belong to their authors.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

interface Source {
  repository: string;
  commit: string;
  paths: string[];
}
const manifest: Source[] = JSON.parse(
  await readFile(new URL('manifest.json', import.meta.url), 'utf8'),
);
const directory = new URL('files/', import.meta.url);
await mkdir(directory, { recursive: true });

const queue = manifest.flatMap(({ repository, commit, paths }) =>
  paths.map((path) => {
    const url = `https://raw.githubusercontent.com/${repository}/${commit}/${encodeURI(path)}`;
    const id = createHash('sha256').update(url).digest('hex').slice(0, 8);
    const name = `${repository.replace('/', '__')}__${path.split('/').pop()}__${id}.wgsl`;
    return { url, file: new URL(encodeURIComponent(name), directory) };
  }),
);
const total = queue.length;
const missing: string[] = [];
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let next = queue.pop(); next; next = queue.pop()) {
      if (existsSync(next.file)) continue;
      const response = await fetch(next.url).catch(() => null);
      if (response?.ok) await writeFile(next.file, await response.text());
      else missing.push(next.url);
    }
  }),
);
console.log(`${total - missing.length} of ${total} files are here`);
for (const url of missing) console.log(`missing: ${url}`);
// A repository may disappear; a corpus that mostly has is not a corpus any more.
if (missing.length > total / 10) process.exitCode = 1;
