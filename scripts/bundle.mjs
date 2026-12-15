// Bundles a server app (apps/api or apps/worker) into one ESM file with esbuild.
//
// Usage (from the app directory): node ../../scripts/bundle.mjs src/main.ts dist/main.js
//
// - Workspace packages (@peepo/*) ship TypeScript source, so they are compiled into the bundle.
// - Every other package stays external and is loaded from node_modules at runtime. That keeps
//   native modules, Prisma's WASM query compiler and dynamic imports working unchanged.
// - Under pnpm's strict layout the runtime can only resolve the app's *direct* dependencies, so the
//   build fails if the bundle imports a package the app's package.json does not declare. Without
//   this check the gap would only show up as a crash inside the deployed container.
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) {
  console.error('usage: bundle.mjs <entry.ts> <outfile.js>');
  process.exit(2);
}

const appDir = process.cwd();
const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const declared = new Set(Object.keys(pkg.dependencies ?? {}));
const builtins = new Set(builtinModules);

/** "@scope/name/sub/path" → "@scope/name"; "name/sub" → "name". */
function packageName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

const externals = new Map(); // package → first importer, for the error message

/** @type {import('esbuild').Plugin} */
const externalizeDependencies = {
  name: 'externalize-dependencies',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith('node:') || builtins.has(args.path)) {
        return { path: args.path, external: true };
      }
      const name = packageName(args.path);
      if (name.startsWith('@peepo/')) return undefined; // bundle workspace source
      if (!externals.has(name)) externals.set(name, path.relative(appDir, args.importer));
      return { path: args.path, external: true };
    });
  },
};

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [externalizeDependencies],
});

const missing = [...externals].filter(([name]) => !declared.has(name));
if (missing.length > 0) {
  console.error(`\n${pkg.name}: the bundle imports packages that are not direct dependencies:`);
  for (const [name, importer] of missing) console.error(`  - ${name} (imported by ${importer})`);
  console.error('Add them to dependencies (exact versions) so they exist at runtime.\n');
  process.exit(1);
}
console.log(`${pkg.name}: bundled ${entry} → ${outfile} (${externals.size} external packages)`);
