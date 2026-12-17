// Builds the dependency-map frame (resources/depgraph) into resources/depgraph/build,
// the folder manifest.yml serves as the "depgraph" resource. Run by `npm run build` and `npm run deploy`.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

const src = 'resources/depgraph/src';
const out = 'resources/depgraph/build';
mkdirSync(out, { recursive: true });
await build({ entryPoints: [`${src}/main.js`], bundle: true, minify: true, format: 'iife',
  target: 'es2019', outfile: `${out}/graph.js`, logLevel: 'warning' });
for (const f of ['index.html', 'graph.css']) copyFileSync(`${src}/${f}`, `${out}/${f}`);
console.log(`Built ${out}`);
