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
  const placeholder = /<template id="view-[^"]+"><\/template><script src="(\/views\/[^"\s]+)"><\/script>/g;
  if (![...index.matchAll(placeholder)].length) throw new Error('The page has no view mounts');
  // Markup the views share: scripts of views/ with no place of their own in the page.
  const shared = classicScripts.filter((path) => path.startsWith('/views/') && !index.includes(`></template><script src="${path}">`));
  return index.replace(placeholder, (_, path) => {
    let fragment;
    const marker = { replaceWith(markup) { fragment = markup; } };
    const context = vm.createContext({
      document: {
        currentScript: { previousElementSibling: marker },
        createRange: () => ({ selectNode() {}, createContextualFragment: (markup) => markup }),
      },
    });
    for (const one of [...shared, path]) vm.runInContext(sourceOf(one), context, { filename: one });
    if (typeof fragment !== 'string') throw new Error(`The view ${path} did not render`);
    return fragment.trim();
  });
}
