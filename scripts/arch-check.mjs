import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, posix, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from '@babel/parser';

const root = fileURLToPath(new URL('../', import.meta.url));
const lineCeiling = 1499;
const fileCeilings = {
  'src/resident.ts': 1470,
  'src/index.ts': 150,
  'public/app.js': 650,
  'public/index.html': 1250,
};
const moduleCeiling = 700;
const domainDirectories = ['src/resident/', 'src/routes/'];
const pageModule = /^public\/(app|views)\/.+\.js$/;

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

// Strongly connected components report each group of mutually dependent modules once.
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
  for (const cycle of cycles) errors.push(`Circular dependency among ${cycle.join(', ')}`);
  for (const [file, edges] of all) {
    if (isDomainFile(file) && edges.has('src/resident.ts')) errors.push(`${file} imports the Resident Durable Object`);
  }
  return { cycles, runtimeCycles: cyclesIn(runtime), errors };
}

function walk(directory) {
  return readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
}

function lineCount(text) {
  return text.length ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
}

export function checkFileSize(file, bytes) {
  if (file.startsWith('public/vendor/') || ['package-lock.json', 'npm-shrinkwrap.json'].includes(basename(file)) || bytes.includes(0)) return null;
  const ceiling = fileCeilings[file] ?? (isDomainFile(file) || pageModule.test(file) ? moduleCeiling : lineCeiling);
  const lines = lineCount(bytes.toString('utf8'));
  return lines > ceiling ? `${file} has ${lines} lines (ceiling ${ceiling})` : null;
}

export function checkPageScripts(html, files) {
  const errors = [];
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].flatMap(([, attributes]) => {
    const src = attributes.match(/\bsrc\s*=\s*(["'])(\/[^"']+)\1/i)?.[2];
    if (!src) return [];
    return [{ src, ordered: !/\s(?:async|defer)(?:[\s=]|$)|\btype\s*=\s*["']module["']/i.test(attributes) }];
  });
  const boot = scripts.findIndex(({ src }) => src === '/app.js');
  if (scripts.filter(({ src }) => src === '/app.js').length !== 1 || !scripts[boot]?.ordered) {
    errors.push('/app.js must load once as an ordered classic script');
  }
  const known = new Set(files.filter((file) => pageModule.test(file)).map((file) => file.slice('public'.length)));
  for (const path of known) {
    const positions = scripts.flatMap(({ src }, index) => src === path ? [index] : []);
    if (positions.length !== 1 || !scripts[positions[0]].ordered || (path.startsWith('/app/') && positions[0] >= boot)) {
      errors.push(`${path} must load once as an ordered classic script${path.startsWith('/app/') ? ' before /app.js' : ''}`);
    }
  }
  for (const { src } of scripts) {
    if (pageModule.test(`public${src}`) && !known.has(src)) errors.push(`${src} is loaded by the page but its file is missing`);
  }
  return errors;
}

function main() {
  const files = walk('src').filter((file) => file.endsWith('.ts'));
  const sources = new Map(files.map((file) => [file, readFileSync(join(root, file), 'utf8')]));
  const { cycles, runtimeCycles, errors } = analyzeFiles(sources);
  const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const pageFiles = walk('public').filter((file) => pageModule.test(file));
  // Discover staged files and non-ignored new files, as well as the source and page modules used by the checks.
  for (const file of new Set([...tracked, ...files, ...pageFiles])) {
    let bytes;
    try {
      bytes = readFileSync(join(root, file));
    } catch (error) {
      if (error.code === 'ENOENT') continue; // A deletion not staged yet.
      throw error;
    }
    const error = checkFileSize(file, bytes);
    if (error) errors.push(error);
  }
  errors.push(...checkPageScripts(readFileSync(join(root, 'public/index.html'), 'utf8'), pageFiles));
  const sizes = Object.entries(fileCeilings).map(([file, ceiling]) => {
    const text = sources.get(file) ?? readFileSync(join(root, file), 'utf8');
    return `${file} ${lineCount(text)}/${ceiling}`;
  });
  if (errors.length) {
    for (const error of errors) console.error(`arch: ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`arch: ${files.length} TypeScript files, ${cycles.length} dependency cycles (${runtimeCycles.length} at runtime)`);
    console.log(`arch: ${sizes.join(', ')}`);
    console.log(`arch: repository text files are below ${lineCeiling + 1} lines (lockfiles and vendor files excluded)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
