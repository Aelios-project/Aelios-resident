import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const publicRoot = new URL('../../public/', import.meta.url);
const sourceOf = (path) => readFileSync(new URL(`.${path}`, publicRoot), 'utf8');
const index = sourceOf('/index.html');
const classicScripts = [...index.matchAll(/<script src="(\/[^"\s]+)"\s*><\/script>/g)].map((match) => match[1]);
const boot = classicScripts.indexOf('/app.js');

/** Run the page's classic application scripts, with only the optional features a fixture models. */
export function loadAppScripts(context, { extra = [] } = {}) {
  if (boot < 0) throw new Error('The page boot script is missing');
  const sources = [];
  for (const path of classicScripts.slice(0, boot + 1)) {
    if (path !== '/app.js' && !path.startsWith('/app/') && extra !== 'all' && !extra.includes(path)) continue;
    const source = sourceOf(path);
    vm.runInContext(source, context, { filename: path });
    sources.push(source);
  }
  return sources.join('\n');
}

/** Exercise the production markup mount for tests that inspect the complete page. */
export function loadPageHtml() {
  const placeholder = /<template id="view-settings"><\/template><script src="(\/views\/[^"\s]+)"><\/script>/;
  const view = index.match(placeholder);
  if (!view) throw new Error('The settings mount is missing');
  let fragment;
  const marker = { replaceWith(markup) { fragment = markup; } };
  vm.runInNewContext(sourceOf(view[1]), {
    document: {
      currentScript: { previousElementSibling: marker },
      createRange: () => ({ selectNode() {}, createContextualFragment: (markup) => markup }),
    },
  }, { filename: view[1] });
  if (typeof fragment !== 'string') throw new Error('The settings mount did not render');
  return index.replace(view[0], () => fragment.trim());
}
