import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeFiles, checkFileSize, checkPageScripts, collectSpecifiers } from '../scripts/arch-check.mjs';

test('the parser reads compact declarations, comments and nested import expressions', () => {
  const code = `
    import{Resident}from'../resident';
    export*from'./runtime';
    import type { /* } */ Contract } from './contract';
    type Shape = import('../resident').Resident;
    const load = () => import('./loaded');
    const example = "export * from './example'";
    // import './comment';
  `;
  assert.deepEqual(collectSpecifiers(code), [
    { specifier: '../resident', runtime: true },
    { specifier: './runtime', runtime: true },
    { specifier: './contract', runtime: false },
    { specifier: '../resident', runtime: false },
    { specifier: './loaded', runtime: true },
  ]);
});

test('type-only bindings and runtime re-exports are distinguished', () => {
  const code = `
    import './side-effects';
    import { type Config, resolve } from './mixed';
    import { type Result } from './types';
    export { type Contract } from './contract';
    export type * from './public-types';
    export * as values from './values';
    import { parse } from '@babel/parser';
  `;
  assert.deepEqual(collectSpecifiers(code), [
    { specifier: './side-effects', runtime: true },
    { specifier: './mixed', runtime: true },
    { specifier: './types', runtime: false },
    { specifier: './contract', runtime: false },
    { specifier: './public-types', runtime: false },
    { specifier: './values', runtime: true },
  ]);
});

test('both domain directories reject any form of back-import to Resident', () => {
  const files = new Map([
    ['src/resident.ts', 'export class Resident {}'],
    ['src/resident/push.ts', "import{Resident}from'../resident';"],
    ['src/resident/stickers.ts', "type Owner = import('../resident.js').Resident;"],
    ['src/routes/chat.ts', "export*from'../resident';"],
    ['src/routes/config.ts', "const lazy = () => import('../resident');"],
  ]);
  const { errors } = analyzeFiles(files);
  assert.deepEqual(errors, [...files.keys()].slice(1).map((file) => `${file} imports the Resident Durable Object`));
});

test('cycles through types are reported even when runtime dependencies are acyclic', () => {
  const files = new Map([
    ['src/a.ts', "import{B}from'./b';"],
    ['src/b.ts', "export type Owner = import('./a').A;"],
  ]);
  const report = analyzeFiles(files);
  assert.deepEqual(report.cycles, [['src/a.ts', 'src/b.ts']]);
  assert.deepEqual(report.runtimeCycles, []);
  assert.deepEqual(report.errors, ['Circular dependency among src/a.ts, src/b.ts']);
});

test('both the former Resident cycle and a larger cycle are rejected', () => {
  const files = new Map([
    ['src/resident.ts', "import './task-worker';"],
    ['src/task-worker.ts', "import './resident';"],
    ['src/events.ts', "import './resident';"],
  ]);
  assert.deepEqual(analyzeFiles(files).errors, ['Circular dependency among src/resident.ts, src/task-worker.ts']);
  files.set('src/task-worker.ts', "import './resident'; import './events';");
  assert.deepEqual(analyzeFiles(files).errors, ['Circular dependency among src/events.ts, src/resident.ts, src/task-worker.ts']);
});

test('the shell and routes can use leaf modules without a dependency cycle', () => {
  const files = new Map([
    ['src/resident.ts', "export { serve } from './resident/serve';"],
    ['src/resident/serve.ts', "import '../format';"],
    ['src/routes/chat.ts', "type Contract = import('../resident/serve').Contract;"],
    ['src/format/index.ts', 'export const format = String;'],
  ]);
  assert.deepEqual(analyzeFiles(files), { cycles: [], runtimeCycles: [], errors: [] });
});

test('the repository limit counts lines with or without a final newline', () => {
  const allowed = 'line\n'.repeat(1499);
  assert.equal(checkFileSize('relay/script.py', Buffer.from(allowed)), null);
  assert.equal(checkFileSize('relay/script.py', Buffer.from(`${allowed}line`)), 'relay/script.py has 1500 lines (ceiling 1499)');
  assert.equal(checkFileSize('test/nested/suite.mjs', Buffer.from('line\n'.repeat(1500))), 'test/nested/suite.mjs has 1500 lines (ceiling 1499)');
  assert.equal(checkFileSize('public/app/chat.js', Buffer.from('line\n'.repeat(701))), 'public/app/chat.js has 701 lines (ceiling 700)');
  assert.equal(checkFileSize('public/views/settings.js', Buffer.from('line\n'.repeat(701))), 'public/views/settings.js has 701 lines (ceiling 700)');
  assert.equal(checkFileSize('acp-box/package-lock.json', Buffer.from(allowed.repeat(2))), null);
  assert.equal(checkFileSize('public/vendor/framework.js', Buffer.from(allowed.repeat(2))), null);
  assert.equal(checkFileSize('public/icon.png', Buffer.from(`\0${allowed.repeat(2)}`)), null);
});

test('the page registers each feature and view exactly once in usable order', () => {
  const files = ['public/app/chat.js', 'public/views/settings.js'];
  const view = '<script src="/views/settings.js"></script>';
  const boot = '<script src="/app.js"></script>';
  const chat = '<script src="/app/chat.js"></script>';
  const error = '/app/chat.js must load once as an ordered classic script before /app.js';
  assert.deepEqual(checkPageScripts(chat + boot + view, files), []);
  assert.deepEqual(checkPageScripts(boot + chat + view, files), [error]);
  assert.deepEqual(checkPageScripts(chat + chat + boot + view, files), [error]);
  assert.deepEqual(checkPageScripts('<script src="/app/chat.js" defer></script>' + boot + view, files), [error]);
  assert.deepEqual(checkPageScripts(chat + boot, files), ['/views/settings.js must load once as an ordered classic script']);
  assert.deepEqual(checkPageScripts(chat + boot + view, files.slice(0, 1)), ['/views/settings.js is loaded by the page but its file is missing']);
});
