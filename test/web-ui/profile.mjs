import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { html } from "./harness.mjs";

// Its page: who it is on top, then a row for each thing (HOME, test/web-ui/settings.mjs), and nothing said that a row says.
const profile = html.slice(html.indexOf('<!-- ===== the resident\'s page'), html.indexOf('<!-- ===== the persona ===== -->'));
assert.ok(profile.includes('x-for="row in rows"') && profile.includes('@click="openRow(row.id)"') && profile.includes('x-text="rowText(row.id)"'));
assert.ok(profile.includes(':aria-current="paned && rowOf() === row.id ? \'page\' : null"'), 'on a wide screen the open row is marked');
assert.match(readFileSync('public/app.css', 'utf8'), /\.page > \* \{ flex-shrink: 0; \}/);
assert.match(readFileSync('public/settings.css', 'utf8'), /\.shell\.two-pane \{ display: grid;/);
console.log('PASS its page: a row for each thing, beside what is open on a wide screen, and it scrolls');
