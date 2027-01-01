/**
 * Bundles dist/ into dist/bundle, which the image runs. Node keeps the source of every module it loads in memory, comments included, and thousands of small modules cost more than one large one.
 * bun scripts/bundle.mjs, after `nest build`
 */
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const dist = join(import.meta.dirname, '../dist');
const templates = await readdir(join(dist, 'mail/templates'));

await rm(join(dist, 'bundle'), { recursive: true, force: true });

const { outputs } = await Bun.build({
  entrypoints: [
    join(dist, 'main.js'),
    ...templates
      .filter((file) => file.endsWith('.js'))
      .map((file) => join(dist, 'mail/templates', file)),
  ],
  root: dist,
  outdir: join(dist, 'bundle'),
  target: 'node',
  format: 'esm',
  splitting: true,
  // Bun would otherwise write "development" in, whatever the image sets.
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: { whitespace: true, syntax: true },
  plugins: [
    {
      name: 'class-names',
      setup(build) {
        // Two classes of one name cannot share a chunk, so Bun renames one, and Swagger would publish the new name.
        build.onLoad({ filter: /\/api\/dist\/.*\.js$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8');
          const names = source.matchAll(
            /(?<=^|[;}\n])(?:export )?class (\w+)/g,
          );
          return {
            loader: 'js',
            contents: [
              source,
              ...Array.from(
                names,
                ([, name]) =>
                  `Object.defineProperty(${name},'name',{value:'${name}'});`,
              ),
            ].join('\n'),
          };
        });
      },
    },
  ],
  // The mailer looks for templates/ next to the module that configures it, which ends up in a chunk.
  naming: { entry: '[dir]/[name].[ext]', chunk: 'mail/[name]-[hash].[ext]' },
  external: [
    // Loads native code by its own path.
    'ssh2',
    // Telemetry patches packages as they are required, which a bundle never does; the image runs dist/main.js when it is on.
    '@opentelemetry/auto-instrumentations-node',
    '@opentelemetry/sdk-node',
    '@pyroscope/nodejs',
    // Nest's mapped types require it as they run, out of a bundle's sight. With a copy of its own in here, `PickType` and its kin would look for the decorators of their parent in the other one and drop every `@Type` and `@Transform`.
    'class-transformer',
    // Optional peers that Nest and its mailer look for and do without.
    '@apollo/gateway',
    '@apollo/subgraph',
    '@as-integrations/fastify',
    '@fastify/*',
    '@nestjs/microservices',
    '@nestjs/microservices/*',
    '@nestjs/websockets/*',
    'preview-email',
  ],
});

// One character outside Latin-1 makes V8 hold the whole file at two bytes a character.
await Promise.all(
  outputs.map(async (output) => {
    const source = await output.text();
    await Bun.write(
      output.path,
      source.replace(
        /[^\0-\x7f]/g,
        (character) =>
          `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
      ),
    );
  }),
);

console.log(`Bundled dist/main.js into ${outputs.length} files`);
