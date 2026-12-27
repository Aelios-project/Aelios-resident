// The page's look, as its user wants it (主题): CSS another AI wrote, worn over the page's own. Whoever wrote it is not
// trusted: the browser parses it, and only what changes how this page looks is written out again. It loads nothing from
// anywhere, so what is on the page cannot leave through it.
function residentThemePage() {
  var MAX = 128 * 1024;
  var guide = '';
  // ?theme=off opens the page in its own look, for one that got in the way: it can be put back from there.
  var off = typeof location !== 'undefined' && /[?&]theme=off\b/.test(location.search);

  // ---- reading a theme ----
  // A block of its own that holds rules or frames; a font, an import and the like are left out.
  var BLOCKS = /^@(media|supports|container|layer|scope|starting-style|(-webkit-)?keyframes)\b/i;
  // What reaches for something outside the page. A name spelled with an escape (\75rl) is not read, it is refused.
  var OUTSIDE = /\\|(url|src|image|image-set|element|attr)\s*\(|@import/i;
  // The whole page, and nothing in it: where the colours are set.
  var ROOT = /^(:root|html)(\[[^\]]*\])*$/i;

  /** CSS without its comments, and with nothing in its strings: what is left is only what it does. A picture it carries itself goes too. */
  function bare(text) {
    text = text.replace(/\r\n?|\f/g, '\n');
    var left = '';
    var i = 0;
    while (i < text.length) {
      var c = text.charAt(i);
      if (c === '/' && text.charAt(i + 1) === '*') {
        var ends = text.indexOf('*/', i + 2);
        if (ends < 0) return left + '/*';
        i = ends + 2;
      } else if (c === '"' || c === "'") {
        var from = i + 1;
        for (i = from; i < text.length && text.charAt(i) !== c && text.charAt(i) !== '\n'; i += 1) if (text.charAt(i) === '\\') i += 1;
        var said = text.slice(from, i);
        i += 1;
        // With a # it would point at something inside the picture, which is loaded in another way.
        var rest = /^data:image\/[^#]*$/.test(said) && /url\(\s*$/i.test(left.slice(-40)) && /^\s*\)/.exec(text.slice(i, i + 40));
        if (rest) { left = left.replace(/url\(\s*$/i, ' '); i += rest[0].length; } else left += '""';
      } else { left += c; i += 1; }
    }
    return left;
  }
  // "a: b; c: d" by its semicolons ("a, b" by its commas), not by those inside a string, a comment or brackets.
  function parts(text, mark) {
    var found = [];
    var from = 0;
    var depth = 0;
    for (var i = 0; i < text.length; i += 1) {
      var c = text.charAt(i);
      if (c === '\\') i += 1;
      else if (c === '/' && text.charAt(i + 1) === '*') { i = text.indexOf('*/', i + 2) + 1; if (!i) break; }
      else if (c === '"' || c === "'") { for (i += 1; i < text.length && text.charAt(i) !== c; i += 1) if (text.charAt(i) === '\\') i += 1; }
      else if ('([{'.indexOf(c) >= 0) depth += 1;
      else if (')]}'.indexOf(c) >= 0) depth -= 1;
      else if (c === mark && !depth) { found.push(text.slice(from, i)); from = i + 1; }
    }
    found.push(text.slice(from));
    return found.map(function (part) { return part.trim(); }).filter(Boolean);
  }
  /** What can be worn of it, its colours alone, and how much of it was left out. */
  function cleanTheme(text) {
    var away = document.implementation.createHTMLDocument('');
    var style = away.createElement('style');
    style.textContent = text.replace(/\r\n?|\f/g, '\n');
    away.head.appendChild(style);
    var left = 0;
    var colours = '';
    function said(rule) {
      return parts(rule.style.cssText, ';').filter(function (one) {
        // A word without its quotes would leave the line it stands for empty.
        var out = OUTSIDE.test(bare(one)) || (/^--word-/.test(one) && !/["']/.test(one));
        if (out) left += 1;
        return !out;
        // Without !important: the page hides what is not on with a plain style, and that has to win.
      }).map(function (one) { return one.replace(/\s*!\s*important$/i, '') + ';'; }).join(' ');
    }
    function written(rules, inner) {
      return Array.from(rules).map(function (rule) {
        var head = rule.selectorText || rule.keyText;
        if (!head) {
          var at = rule.cssText.indexOf('{');
          if (at < 0 && rule.style) return said(rule);
          if (/^@layer [\w\s.,-]+;?$/i.test(rule.cssText)) return rule.cssText + '\n';
          head = at < 0 ? '' : rule.cssText.slice(0, at).trim();
          if (!rule.cssRules || !BLOCKS.test(head)) { left += 1; return ''; }
        }
        var own = rule.style ? said(rule) : '';
        if (!inner && parts(head, ',').every(function (one) { return ROOT.test(one); })) {
          colours += head + ' { ' + parts(own, ';').filter(function (one) { return /^(--(?!word-)|color-scheme)/.test(one); }).join('; ') + ' }\n';
        }
        var body = own + (rule.cssRules && rule.cssRules.length ? '\n' + written(rule.cssRules, true) : '');
        return body.trim() ? head + ' { ' + body + ' }\n' : '';
      }).join('');
    }
    return { css: style.sheet ? written(style.sheet.cssRules) : '', colours: colours, left: left };
  }

  /** The CSS in what was copied from another AI: the code alone, or its whole reply. '' without any, null when its end is missing. */
  function themeCopied(text) {
    var blocks = [];
    text.replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?=\n[ \t]*\1|$)/g, function (all, fence, code) { blocks.push(code); return all; });
    var css = blocks.length ? blocks.reduce(function (a, b) { return b.length > a.length ? b : a; }) : text.slice(Math.max(0, text.search(/\/\*|:root|^[ \t]*[.#@*:[\w-][^\n{};]*\{/m)));
    var rules = bare(css);
    if (rules.indexOf('{') < 0) return '';
    return rules.split('{').length > rules.split('}').length || rules.indexOf('/*') >= 0 ? null : css.trim();
  }
  function nameIn(css) {
    var named = /\/\*[\s*!]*(?:主题)?(?:名称?|name|theme)\s*[:：]\s*([^\n*]{1,40})/i.exec(css.slice(0, 2000));
    return named ? named[1].trim() : '自定义';
  }

  // ---- wearing it ----
  // While the page asks for a yes (what a machine may do, where a work may go), only the colours are worn: what is asked,
  // and which button says what, is then drawn by the page alone.
  var asked = false;
  function wear(css) {
    var style = document.querySelector && document.querySelector('style#theme');
    if (style && !css) style.remove();
    if (!css) return 0;
    if (!style) style = document.head.appendChild(Object.assign(document.createElement('style'), { id: 'theme' }));
    var clean = cleanTheme(css);
    style.textContent = asked ? clean.colours : clean.css;
    return clean.left;
  }

  // Whether the words can be read, day and night: a few places that are always there, measured as the browser draws them.
  var SEEN = [['row ai', 'bubble first last'], ['row me', 'bubble'], ['compose', 'field'], ['card', 'hint'], ['card', 'btn primary']];
  function luminance(rgb) {
    return [.2126, .7152, .0722].reduce(function (sum, part, i) { var v = rgb[i] / 255; return sum + part * (v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4)); }, 0);
  }
  function hardToRead() {
    var root = document.documentElement;
    var now = root.dataset.theme;
    var shell = Object.assign(document.createElement('div'), { className: 'shell' });
    try {
      var pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      var paint = function (colour) { pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1); return luminance(pen.getImageData(0, 0, 1, 1).data); };
      shell.style.cssText = 'position: absolute; visibility: hidden; height: 0; overflow: hidden';
      var spots = SEEN.map(function (spot) {
        var around = shell.appendChild(Object.assign(document.createElement('div'), { className: spot[0] }));
        return around.appendChild(Object.assign(document.createElement('div'), { className: spot[1], textContent: '字' }));
      });
      document.body.appendChild(shell);
      var modes = ['dark', 'light'].filter(function (mode) {
        root.dataset.theme = mode;
        return spots.some(function (spot) {
          var grounds = [];
          for (var el = spot; el; el = el.parentElement) {
            var look = getComputedStyle(el);
            // A picture or a gradient: not one colour to measure.
            if (look.backgroundImage !== 'none') return false;
            grounds.unshift(look.backgroundColor);
          }
          grounds.forEach(paint);
          var ground = paint('transparent');
          var words = paint(getComputedStyle(spot).color);
          return (Math.max(ground, words) + .05) / (Math.min(ground, words) + .05) < 4;
        });
      });
      return modes.length === 2 ? '部分文字与背景接近，可能不清晰' : modes.length ? (modes[0] === 'dark' ? '深色' : '浅色') + '模式下，部分文字与背景接近，可能不清晰' : '';
    } catch (e) { return ''; } finally { root.dataset.theme = now; shell.remove(); }
  }

  // Whether the chat can still be used in it, day and night: the way to the settings, where a look is put back, and the
  // box to type in are there to be seen and tapped. Nothing said while neither is on the page.
  function inTheWay() {
    var root = document.documentElement;
    var now = root.dataset.theme;
    var needed = ['.top .to-page', '.compose textarea'].map(function (one) { return document.querySelector(one); }).filter(Boolean);
    try {
      return ['dark', 'light'].some(function (mode) {
        root.dataset.theme = mode;
        return needed.some(function (el) {
          var box = el.getBoundingClientRect();
          for (var up = el, seen = 1; up; up = up.parentElement) seen *= Number(getComputedStyle(up).opacity);
          var hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return box.width < 16 || box.height < 16 || seen < .3 || getComputedStyle(el).visibility !== 'visible' || !hit || hit !== bar && !el.contains(hit);
        });
      });
    } finally { root.dataset.theme = now; }
  }

  // Asked over the page before a look is kept. In a tree of its own, and above everything (popover), so no look can hide
  // it, cover it or word it differently.
  var bar = null;
  function askOver(title, notes, answer) {
    if (bar) bar.remove();
    bar = null;
    if (!title) return;
    bar = document.createElement('div');
    bar.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; left: 0; right: 0; bottom: calc(86px + env(safe-area-inset-bottom)); display: flex; justify-content: center; pointer-events: none; width: 100%; height: auto; margin: 0; padding: 0; border: 0; top: auto; background: none; overflow: visible';
    var inner = bar.attachShadow({ mode: 'open' });
    var add = function (to, tag, css, text) { var el = document.createElement(tag); el.style.cssText = css; if (text) el.textContent = text; return to.appendChild(el); };
    var font = 'font: 14px/1.5 system-ui, -apple-system, "PingFang SC", sans-serif; ';
    var box = add(inner, 'div', font + 'pointer-events: auto; box-sizing: border-box; width: min(380px, calc(100vw - 24px)); padding: 12px 12px 12px 16px; border-radius: 16px; background: #fff; color: #1c1d29; box-shadow: 0 8px 30px rgba(0, 0, 0, .35)');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-label', title);
    var line = add(box, 'div', 'display: flex; align-items: center; gap: 8px');
    add(line, 'b', 'flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap', title);
    [['取消', '#eeeef3', '#1c1d29', false], ['应用', '#3f4bd8', '#fff', true]].forEach(function (one) {
      add(line, 'button', font + 'flex: none; height: 36px; padding: 0 16px; border: 0; border-radius: 10px; cursor: pointer; background: ' + one[1] + '; color: ' + one[2], one[0]).onclick = function () { answer(one[3]); };
    });
    notes.forEach(function (note) { add(box, 'div', 'margin-top: 6px; font-size: 13px; color: #5a5b6e', note); });
    document.documentElement.appendChild(bar);
    if (bar.showPopover) { bar.popover = 'manual'; bar.showPopover(); }
  }

  // The last one worn on this device, so the page does not open in another look first.
  function kept(id) { return 'resident.look.' + id; }
  function keepHere(id, css) { try { if (css) localStorage.setItem(kept(id), css); else localStorage.removeItem(kept(id)); } catch (e) {} }

  return {
    look: { css: '', name: '' },
    // Which of the ones the resident made is worn, and which is being fetched to try on.
    lookWorn: '',
    lookOffer: '',
    lookDraft: '',
    lookIdea: '',
    lookPrompt: '',
    lookGuided: false,
    lookBusy: false,
    lookError: '',
    // Kept, but taken off by itself: it left no way to use the page.
    lookStopped: '',

    /** '' for the page's own. */
    wearLook(css) {
      this.look = { css: css || '', name: css ? nameIn(css) : '' };
      this.lookDraft = '';
      askOver('');
      wear(off || css === this.lookStopped ? '' : css);
      this.applyTheme();
    },
    // The one kept on this device, before anything is asked of the server.
    wearKept() {
      var here = '';
      try { here = localStorage.getItem(kept(this.resident)) || ''; } catch (e) {}
      if (here !== this.look.css) this.wearLook(here);
      return here;
    },
    async loadLook() {
      var id = this.resident;
      var here = this.wearKept();
      this.checkLook();
      var worn = await this.api('/web/theme');
      var css = worn.css || '';
      this.lookWorn = worn.look || '';
      keepHere(id, css);
      // Not over one that was tried or chosen while this was on its way.
      if (css === here || this.look.css !== here || this.lookDraft) return;
      this.wearLook(css);
      this.checkLook();
    },

    // One that leaves no way to use the page is taken off for now; it stays kept, and can be put back from its page.
    // Looked at once its own movements are over, and twice, so nothing that only passes by counts.
    checkLook(tried) {
      if (typeof document === 'undefined' || !document.elementFromPoint || !tried && (!this.look.css || off)) return;
      var css = tried || this.look.css;
      var again = (left, wait) => setTimeout(() => {
        if ((this.lookDraft || this.look.css) !== css || css === this.lookStopped) return;
        if (!this.authed || this.view !== 'chat' || this.game || this.picker.open || this.residents.open || this.calling || this.incomingCall || this.lightbox || !inTheWay()) return;
        if (left) return again(left - 1, 700);
        if (tried) this.settleLook(false); else { this.lookStopped = css; this.wearLook(css); }
        this.notify(tried ? '此主题会遮挡页面，无法使用' : '主题会遮挡页面，已停用');
      }, wait);
      again(1, 1200);
    },
    lookAsks() {
      var game = this.game;
      return this.chatPermissions.length > 0 || this.waitList.items.some(function (item) { return item.perm; }) || Boolean(game && (game.blocked.length || game.link || game.ask || game.moved));
    },
    plainLook(asks) {
      if (asks === asked) return;
      asked = asks;
      wear(this.lookDraft || (off || this.look.css === this.lookStopped ? '' : this.look.css));
      if (!asks) this.checkLook(this.lookDraft);
    },

    // Another AI writes it: the prompt carries the guide, the page's own colours, and the look worn now.
    async loadLookGuide() {
      this.lookError = '';
      if (guide) { this.lookGuided = true; return; }
      try {
        var read = async function (path) { var got = await fetch(path); if (!got.ok) throw new Error(); return got.text(); };
        var texts = await Promise.all([read('/theme-guide.md'), read('/app.css')]);
        guide = texts[0].trim() + '\n\n```css\n' + texts[1].slice(texts[1].indexOf(':root {'), texts[1].indexOf('[x-cloak]')).trim() + '\n```';
        this.lookGuided = true;
      } catch (error) { this.lookError = '提示词加载失败，请重试'; }
    },
    async copyLookPrompt() {
      var idea = this.lookIdea.trim();
      var prompt = '请帮我设计一套聊天网页的主题，写成一份 CSS。\n\n'
        + (idea ? '我想要的样子：' + idea : '我还没说想要什么样子。先问我两三句，弄清楚了再写。')
        + '\n\n下面是主题指南，照它写。\n\n---\n\n' + guide
        + (this.look.css ? '\n\n---\n\n这是我现在用的主题。我要是说在它的基础上改，就改这一份，给我改好的整份；没说就当它不存在。\n\n```css\n' + this.look.css + '\n```' : '');
      try { await navigator.clipboard.writeText(prompt); this.lookPrompt = ''; this.notify('已复制'); } catch (e) { this.lookPrompt = prompt; }
    },
    pasteLook(event) {
      var text = event.target.value;
      // Too short for a theme, or a letter more: somebody is typing.
      if (text.length < 20 || event.data && event.data.length < 20) return;
      event.target.value = '';
      this.tryLook(text);
    },
    async pickLook(event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) this.tryLook(file.size > MAX * 2 ? ' '.repeat(MAX + 1) : await file.text());
    },
    /** Worn at once to be looked at; kept only when they say so, so a page opened again is as it was. */
    tryLook(text, made) {
      this.lookError = '';
      if (new Blob([text]).size > MAX) { this.lookError = '主题最多 ' + MAX / 1024 + ' KB'; return; }
      // One the resident made is worn as it is, so it is known again as that one.
      var css = made ? text : themeCopied(text);
      if (!css) { this.lookError = css === null ? '内容不完整，请复制完整的代码' : '未识别到主题代码'; return; }
      if (!cleanTheme(css).css) { this.lookError = '未识别到主题代码'; return; }
      this.lookDraft = css;
      var left = wear(css);
      this.applyTheme();
      var notes = [left && '已忽略 ' + left + ' 处不支持的内容（外部链接、字体等）', hardToRead()].filter(Boolean);
      askOver('预览：' + nameIn(css), notes, (keep) => this.settleLook(keep));
      if (this.view !== 'chat') this.showChat();
      this.checkLook(css);
    },
    /** Themes the resident made in this reply (src/theme-tool.ts): a card for the last one, to try on. */
    lookCards(line) {
      if (line.role !== 'assistant') return [];
      var made = null;
      (line.activity || []).forEach(function (item) {
        if (item.type !== 'tool' || item.name !== 'theme' || item.state !== 'output-available') return;
        try { var out = JSON.parse(item.output); if (out && out.look) made = out; } catch (e) {}
      });
      return made ? [made] : [];
    },
    async tryOffer(id) {
      if (this.lookOffer) return;
      this.lookOffer = id;
      try { this.tryLook((await this.api('/web/theme?look=' + encodeURIComponent(id))).css, true); if (this.lookError) this.notify(this.lookError); }
      catch (error) { if (!error.moved) this.notify(error.message); } finally { this.lookOffer = ''; }
    },
    async settleLook(keep) {
      if (!keep) return this.wearLook(this.look.css);
      if (this.lookBusy) return;
      off = false;
      await this.saveLook(this.lookDraft);
    },
    async saveLook(css) {
      var id = this.resident;
      this.lookBusy = true;
      try {
        this.lookWorn = (await this.api('/web/theme', { method: 'POST', body: { css: css } })).look || '';
        keepHere(id, css);
        this.lookStopped = '';
        this.wearLook(css);
        this.notify(css ? '已应用' : '已恢复默认');
      } catch (error) { if (!error.moved) this.notify(error.message); } finally { this.lookBusy = false; }
    },
    resetLook() { if (confirm('恢复默认主题？')) return this.saveLook(''); },
    exportLook() {
      var url = URL.createObjectURL(new Blob([this.look.css], { type: 'text/css' }));
      Object.assign(document.createElement('a'), { href: url, download: this.look.name.replace(/[\\/:*?"<>|]/g, ' ') + '.css' }).click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    },
    forgetLooks() {
      try { Object.keys(localStorage).forEach(function (key) { if (key.indexOf(kept('')) === 0) localStorage.removeItem(key); }); } catch (e) {}
    }
  };
}
