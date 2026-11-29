import { readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from '@babel/parser';

const root = fileURLToPath(new URL('../', import.meta.url));
const fileCeilings = {
  'src/resident.ts': 4747,
  'src/index.ts': 820,
  'public/app.js': 3800,
};
const moduleCeiling = 700;
const knownCycle = ['src/resident.ts', 'src/task-worker.ts'];
const domainDirectories = ['src/resident/', 'src/routes/'];

function runtimeDeclaration(kind, specifiers = [], kindKey) {
  return kind !== 'type' && (specifiers.length === 0 || specifiers.some((part) => part[kindKey] !== 'type'));
}

export function collectSpecifiers(code) {
  const specifiers = [];
  function add(source, runtime) {
    if (source?.type === 'StringLiteral' && source.value.startsWith('.')) {
      specifiers.push({ specifier: source.value, runtime });
    }
  }
  function visit(node) {
    switch (node.type) {
      case 'ImportDeclaration':
        add(node.source, runtimeDeclaration(node.importKind, node.specifiers, 'importKind'));
        return;
      case 'ExportAllDeclaration':
        add(node.source, node.exportKind !== 'type');
        return;
      case 'ExportNamedDeclaration':
        add(node.source, runtimeDeclaration(node.exportKind, node.specifiers, 'exportKind'));
        break;
      case 'TSImportType':
        add(node.source ?? node.argument, false);
        break;
      case 'ImportExpression':
        add(node.source, true);
        break;
      case 'CallExpression':
        if (node.callee.type === 'Import') add(node.arguments[0], true);
        break;
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (typeof item?.type === 'string') visit(item);
      } else if (typeof child?.type === 'string') {
        visit(child);
      }
    }
  }
  visit(parse(code, { sourceType: 'module', plugins: ['typescript'], attachComment: false }).program);
  return specifiers;
}

function resolveModule(file, specifier, sources) {
  const candidate = posix.join(posix.dirname(file), specifier);
  return [candidate, `${candidate}.ts`, `${candidate}/index.ts`, candidate.replace(/\.js$/, '.ts')].find((path) => sources.has(path));
}

function dependencyGraphs(sources) {
  const all = new Map();
  const runtime = new Map();
  for (const [file, text] of sources) {
    const edges = new Set();
    const valueEdges = new Set();
    let specifiers;
    try {
      specifiers = collectSpecifiers(text);
    } catch (error) {
      throw new Error(`Cannot parse ${file}: ${error.message}`, { cause: error });
    }
    for (const { specifier, runtime: valueEdge } of specifiers) {
      const target = resolveModule(file, specifier, sources);
      if (!target) continue;
      edges.add(target);
      if (valueEdge) valueEdges.add(target);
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

function isDomainFile(file) {
  return domainDirectories.some((dir) => file.startsWith(dir));
}

export function analyzeFiles(sources) {
  const { all, runtime } = dependencyGraphs(sources);
  const errors = [];
  const cycles = cyclesIn(all);
  for (const cycle of cycles) {
    const approved = cycle.length === knownCycle.length && cycle.every((file, i) => file === knownCycle[i] && !all.get(file).has(file));
    if (!approved) errors.push(`Circular dependency among ${cycle.join(', ')}`);
  }
  for (const [file, edges] of all) {
    if (isDomainFile(file) && edges.has('src/resident.ts')) errors.push(`${file} imports the Resident Durable Object`);
  }
  return { cycles, runtimeCycles: cyclesIn(runtime), errors };
}

function main() {
  const files = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
  const sources = new Map(files.map((file) => [file, readFileSync(join(root, file), 'utf8')]));
  const { cycles, runtimeCycles, errors } = analyzeFiles(sources);

  function checkLines(file, ceiling) {
    const text = sources.get(file) ?? readFileSync(join(root, file), 'utf8');
    const lines = text.length ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
    if (lines > ceiling) errors.push(`${file} has ${lines} lines (ceiling ${ceiling})`);
    return `${file} ${lines}/${ceiling}`;
  }

  const sizes = Object.entries(fileCeilings).map(([file, ceiling]) => checkLines(file, ceiling));
  for (const file of files.filter(isDomainFile)) checkLines(file, moduleCeiling);
  if (errors.length) {
    for (const error of errors) console.error(`arch: ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`arch: ${files.length} TypeScript files, ${cycles.length} dependency cycles (${runtimeCycles.length} at runtime)`);
    console.log(`arch: ${sizes.join(', ')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
