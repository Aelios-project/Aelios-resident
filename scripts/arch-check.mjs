import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fileCeilings = {
  'src/resident.ts': 5470,
  'src/index.ts': 820,
  'public/app.js': 3800,
};
const moduleCeiling = 700;
const knownCycle = ['src/resident.ts', 'src/task-worker.ts'];
const domainDirectories = ['src/resident/', 'src/routes/'];

// Match static ESM declarations and skip comments and quoted literals in between them.
// Include type-only imports and re-exports in the full dependency graph.
const comment = String.raw`//[^\r\n]*|/\*[\s\S]*?\*/`;
const space = String.raw`(?:\s|${comment})`;
const named = String.raw`\{[^}]*\}|\*(?:${space}+as${space}+[\w$]+)?`;
const bindings = String.raw`(?:${named}|[\w$]+(?:${space}*,${space}*(?:${named}))?)`;
const declaration = String.raw`(?<![\w$.])(import|export)${space}+(?:(type)${space}+)?(?:(${bindings})${space}+from${space}+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)')`;
const quoted = String.raw`"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'`;
const template = '`(?:\\\\[\\s\\S]|[^`\\\\])*`';
const moduleTokens = new RegExp([declaration, comment, quoted, template].join('|'), 'g');

function onlyTypeBindings(clause) {
  if (!clause?.startsWith('{')) return false;
  const names = clause.slice(1, -1).replace(new RegExp(comment, 'g'), '').split(',').map((name) => name.trim()).filter(Boolean);
  return names.length > 0 && names.every((name) => /^type\s+(?!as\b)/.test(name));
}

function resolveModule(file, specifier, sources) {
  const target = resolve(root, dirname(file), specifier);
  const candidate = relative(root, target).split(sep).join('/');
  return [candidate, `${candidate}.ts`, `${candidate}/index.ts`, candidate.replace(/\.js$/, '.ts')].find((path) => sources.has(path));
}

function dependencyGraphs(sources) {
  const all = new Map();
  const runtime = new Map();
  for (const [file, text] of sources) {
    const edges = new Set();
    const valueEdges = new Set();
    for (const [, kind, type, clause, doubleQuoted, singleQuoted] of text.matchAll(moduleTokens)) {
      const specifier = doubleQuoted ?? singleQuoted;
      if (!specifier?.startsWith('.') || (kind === 'export' && !clause)) continue;
      const target = resolveModule(file, specifier, sources);
      if (!target) continue;
      edges.add(target);
      if (!type && !onlyTypeBindings(clause)) valueEdges.add(target);
    }
    all.set(file, edges);
    runtime.set(file, valueEdges);
  }
  return { all, runtime };
}

// Strongly connected components catch cycles that share an edge with an approved cycle.
function cyclesIn(graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const pending = new Set();
  const cycles = [];
  function visit(file) {
    index.set(file, index.size);
    low.set(file, index.get(file));
    stack.push(file);
    pending.add(file);
    for (const target of graph.get(file)) {
      if (!index.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (pending.has(target)) {
        low.set(file, Math.min(low.get(file), index.get(target)));
      }
    }
    if (low.get(file) !== index.get(file)) return;
    const component = [];
    for (let member; member !== file;) {
      member = stack.pop();
      pending.delete(member);
      component.push(member);
    }
    if (component.length > 1 || graph.get(file).has(file)) cycles.push(component.sort());
  }
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return cycles;
}

const files = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
const sources = new Map(files.map((file) => [file, readFileSync(join(root, file), 'utf8')]));
const { all, runtime } = dependencyGraphs(sources);
const errors = [];
const cycles = cyclesIn(all);
for (const cycle of cycles) {
  const approved = cycle.length === knownCycle.length && cycle.every((file, i) => file === knownCycle[i] && !all.get(file).has(file));
  if (!approved) errors.push(`Circular dependency among ${cycle.join(', ')}`);
}

const domainFiles = files.filter((file) => domainDirectories.some((dir) => file.startsWith(dir)));
for (const file of domainFiles) {
  if (all.get(file).has('src/resident.ts')) errors.push(`${file} imports the Resident Durable Object`);
}

function checkLines(file, ceiling) {
  const text = sources.get(file) ?? readFileSync(join(root, file), 'utf8');
  const lines = text.length ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
  if (lines > ceiling) errors.push(`${file} has ${lines} lines (ceiling ${ceiling})`);
  return `${file} ${lines}/${ceiling}`;
}

const sizes = Object.entries(fileCeilings).map(([file, ceiling]) => checkLines(file, ceiling));
for (const file of domainFiles) checkLines(file, moduleCeiling);
if (errors.length) {
  for (const error of errors) console.error(`arch: ${error}`);
  process.exitCode = 1;
} else {
  console.log(`arch: ${files.length} TypeScript files, ${cycles.length} dependency cycles (${cyclesIn(runtime).length} at runtime)`);
  console.log(`arch: ${sizes.join(', ')}`);
}
