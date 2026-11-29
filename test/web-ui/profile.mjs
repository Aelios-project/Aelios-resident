import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { html } from "./harness.mjs";

// Its page: no row of shortcuts (they are in the chat), a pen for the persona, the model's pill opens the picker,
// and the page scrolls instead of squeezing what is on it.
const profile = html.slice(html.indexOf('<section class="page" x-show="authed && view === \'profile\'">'), html.indexOf('<!-- ===== the persona ===== -->'));
assert.ok(!profile.includes('class="quick"'));
assert.ok(profile.includes('aria-label="改人设"') && !profile.includes('>改</button>'));
assert.ok(profile.includes('<button class="pill" type="button" @click="openPicker()"'));
assert.match(readFileSync('public/app.css', 'utf8'), /\.page > \* \{ flex-shrink: 0; \}/);
console.log('PASS its page: no shortcut row, a pen for the persona, the model pill opens the picker, and it scrolls');
