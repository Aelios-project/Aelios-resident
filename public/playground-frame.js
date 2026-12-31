// The document a playground work runs in (src/works.ts, docs/playground-guide.md). The page's own HTML is untrusted: it
// goes into an <iframe sandbox="allow-scripts …"> without allow-same-origin, so it has an origin of its own and cannot
// reach this page, its sign-in, cookies or storage. In front of the HTML go a content security policy that leaves it no
// network, and playgroundHost, which gives it `window.resident` and saves through one message port. Nothing here is
// trusted to hold it in: the browser does that, and playground.js checks whatever comes through the port.
/* eslint-disable no-var */

/** Runs inside the frame, before the page's code. It is sent there as text, so it uses only what is in it and `boot`. */
function playgroundHost(boot) {
  'use strict';
  var channel = new MessageChannel();
  var port = channel.port1;
  var waiting = new Map();
  var calls = 0;
  var paused = false;
  var saves = new Map(Object.entries(boot.saves));
  var define = function (target, name, descriptor) {
    try { Object.defineProperty(target, name, Object.assign({ configurable: true }, descriptor)); } catch (e) {}
  };
  function problem(code, message) { var error = new Error(message || code); error.code = code; return error; }
  function ask(kind, data, signal) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) return reject(problem('cancelled'));
      var id = ++calls;
      waiting.set(id, { resolve: resolve, reject: reject });
      if (signal) signal.addEventListener('abort', function () {
        if (!waiting.delete(id)) return;
        port.postMessage({ kind: 'cancel', call: id });
        reject(problem('cancelled'));
      }, { once: true });
      try { port.postMessage({ id: id, kind: kind, data: data }); } catch (e) { waiting.delete(id); reject(problem('failed', '只支持可序列化的数据')); }
    });
  }
  var tell = function (kind, data) { port.postMessage({ kind: kind, data: data }); };

  // ---- saves: resident.storage, and localStorage over the same store (a page without an origin has none) ----
  var LOCAL = 'local:';
  var bytes = function (text) { return new Blob([text]).size; };
  function room(key, value) {
    var total = bytes(key) + bytes(value);
    saves.forEach(function (v, k) { if (k !== key) total += bytes(k) + bytes(v); });
    return key.length <= 200 && bytes(value) <= boot.limits.value && total <= boot.limits.total && (saves.has(key) || saves.size < boot.limits.keys);
  }
  function write(key, value) {
    var change = { set: {}, drop: [] };
    if (value === null) { saves.delete(key); change.drop.push(key); }
    else { saves.set(key, value); change.set[key] = value; }
    return ask('save', change);
  }
  function storageOf(items, put, drop) {
    var methods = {
      getItem: function (key) { var value = items().get(String(key)); return value === undefined ? null : value; },
      setItem: function (key, value) { put(String(key), String(value)); },
      removeItem: function (key) { drop(String(key)); },
      key: function (n) { return Array.from(items().keys())[n] ?? null; },
      clear: function () { Array.from(items().keys()).forEach(drop); }
    };
    return new Proxy(methods, {
      get: function (target, name) {
        if (name === 'length') return items().size;
        if (typeof name === 'symbol' || name in target) return target[name];
        return items().get(name);
      },
      set: function (target, name, value) { methods.setItem(name, value); return true; },
      has: function (target, name) { return name in target || items().has(name); },
      deleteProperty: function (target, name) { drop(name); return true; },
      ownKeys: function () { return Array.from(items().keys()); },
      getOwnPropertyDescriptor: function (target, name) {
        return items().has(name) ? { configurable: true, enumerable: true, writable: true, value: items().get(name) } : undefined;
      }
    });
  }
  var locals = function () {
    return new Map(Array.from(saves).filter(function (pair) { return pair[0].indexOf(LOCAL) === 0; }).map(function (pair) { return [pair[0].slice(LOCAL.length), pair[1]]; }));
  };
  var session = new Map();
  define(window, 'localStorage', { value: storageOf(locals, function (key, value) {
    if (!room(LOCAL + key, value)) throw new DOMException('存档空间已满', 'QuotaExceededError');
    write(LOCAL + key, value).catch(function () {});
  }, function (key) { if (saves.has(LOCAL + key)) write(LOCAL + key, null).catch(function () {}); }) });
  define(window, 'sessionStorage', { value: storageOf(function () { return session; }, function (key, value) { session.set(key, value); }, function (key) { session.delete(key); }) });
  // The one way out that a policy does not cover in every browser.
  ['RTCPeerConnection', 'webkitRTCPeerConnection'].forEach(function (name) { define(window, name, { value: undefined }); });
  define(document, 'cookie', { get: function () { return ''; }, set: function () {} });

  var named = function (key) {
    if (typeof key !== 'string' || !key || key.indexOf(LOCAL) === 0) throw problem('failed', '键必须是非空字符串');
    return key;
  };
  var resident = Object.freeze({
    version: 1,
    storage: Object.freeze({
      get: async function (key) { var text = saves.get(named(key)); return text === undefined ? null : JSON.parse(text); },
      set: async function (key, value) {
        var text = JSON.stringify(value);
        if (text === undefined) throw problem('failed', '无法保存此值');
        if (!room(named(key), text)) throw problem('full', '存档空间已满');
        await write(key, text);
      },
      delete: async function (key) { if (saves.has(named(key))) await write(key, null); },
      keys: async function () { return Array.from(saves.keys()).filter(function (key) { return key.indexOf(LOCAL) !== 0; }); }
    }),
    profile: function () { return ask('profile'); },
    // The other residents that can be asked to play, by `who` in a request. A game goes on without them.
    guests: function () { return ask('guests').catch(function () { return []; }); },
    // Nothing in a game hangs on it, so it never fails it.
    event: function (event) { return ask('event', event).catch(function () { return false; }); },
    play: function (request, options) { return ask('play', request, options && options.signal); }
  });
  // Configurable, so a page with a `resident` of its own still runs.
  define(window, 'resident', { value: resident, writable: true });

  // ---- put away: frames and intervals wait, sound is off, and the page is told the way a hidden tab is ----
  var frame = window.requestAnimationFrame.bind(window);
  var unframe = window.cancelAnimationFrame.bind(window);
  var held = new Map();
  var heldId = 0;
  window.requestAnimationFrame = function (fn) {
    if (!paused) return frame(fn);
    held.set(--heldId, fn);
    return heldId;
  };
  window.cancelAnimationFrame = function (id) { if (!held.delete(id)) unframe(id); };
  var every = window.setInterval.bind(window);
  window.setInterval = function (fn, ms) {
    if (typeof fn !== 'function') return every(fn, ms);
    var args = Array.prototype.slice.call(arguments, 2);
    return every(function () { if (!paused) fn.apply(window, args); }, ms);
  };
  var sounds = new Set();
  var silenced = new Set();
  ['AudioContext', 'webkitAudioContext'].forEach(function (name) {
    var Real = window[name];
    if (!Real) return;
    window[name] = class extends Real { constructor(options) { super(options); sounds.add(this); } };
  });
  var play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { sounds.add(this); return play.call(this); };
  function pause(on) {
    if (paused === on) return;
    paused = on;
    sounds.forEach(function (sound) {
      var context = typeof sound.suspend === 'function';
      if (on && (context ? sound.state === 'running' : !sound.paused)) { silenced.add(sound); if (context) sound.suspend(); else sound.pause(); }
      else if (!on && silenced.delete(sound)) Promise.resolve(context ? sound.resume() : play.call(sound)).catch(function () {});
    });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    if (on) return;
    var ready = Array.from(held.values());
    held.clear();
    ready.forEach(function (fn) { frame(fn); });
  }
  define(document, 'hidden', { get: function () { return paused; } });
  define(document, 'visibilityState', { get: function () { return paused ? 'hidden' : 'visible'; } });

  // ---- alert, confirm and prompt, which a sandboxed frame does not have ----
  // They cannot wait for an answer here. The question is shown and the call says no; when the user agrees, the click
  // that asked is sent again, and this time the same question is answered at once.
  var agreed = new Map();
  var DIALOG = 'section{max-width:min(320px,80vw);padding:16px 18px;border-radius:16px;background:var(--resident-panel,#fff);color:var(--resident-text,#111);' +
    'border:1px solid var(--resident-line,#ccc);box-shadow:0 12px 40px rgba(0,0,0,.35);font:15px/1.6 system-ui}p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}' +
    'input{width:100%;box-sizing:border-box;margin-top:12px;min-height:40px;font:inherit}nav{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}' +
    'button{min-height:40px;padding:0 16px;border:1px solid var(--resident-line,#ccc);border-radius:12px;background:none;color:inherit;font:inherit}' +
    'button+button{border:0;background:var(--resident-accent,#e8a27c);color:var(--resident-on-accent,#111)}';
  function show(message, field, then) {
    var box = document.createElement('div');
    var root = box.attachShadow({ mode: 'closed' });
    var add = function (parent, tag, given) { return parent.appendChild(Object.assign(document.createElement(tag), given)); };
    var close = function () { box.remove(); };
    box.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;pointer-events:' + (then ? 'auto' : 'none');
    add(root, 'style', { textContent: DIALOG });
    var card = add(root, 'section', { role: 'alertdialog' });
    add(card, 'p', { textContent: String(message ?? '') });
    if (!then) setTimeout(close, 2600);
    else {
      var input = field === null ? null : add(card, 'input', { value: field });
      if (input) typed(input);
      var row = add(card, 'nav', {});
      add(row, 'button', { textContent: '取消', onclick: close });
      add(row, 'button', { textContent: '确定', onclick: function () { close(); then(input ? input.value : true); } });
    }
    (document.body || document.documentElement).appendChild(box);
  }
  function question(field, unasked) {
    return function (message, given) {
      var key = String(message ?? '');
      if (agreed.has(key)) { var answer = agreed.get(key); agreed.delete(key); return answer; }
      var event = window.event;
      var target = event && event.isTrusted !== undefined && event.target;
      // Asked by a timer or a finished game, not by a click: there is nothing to send again.
      if (!target || !target.dispatchEvent) return unasked(given);
      show(key, field ? String(given ?? '') : null, function (value) {
        agreed.set(key, value);
        target.dispatchEvent(new event.constructor(event.type, event));
        agreed.delete(key);
      });
      return field ? null : false;
    };
  }
  window.alert = function (message) { show(message, null, null); };
  window.confirm = question(false, function () { return true; });
  window.prompt = question(true, function (given) { return given === undefined ? null : String(given); });

  // Sending a form or following a link would take the frame to an address, which is refused and leaves nothing of the
  // page. A form is for its submit event; a link is offered to the user instead.
  HTMLFormElement.prototype.submit = function () {};
  window.addEventListener('submit', function (event) { event.preventDefault(); });
  window.addEventListener('click', function (event) {
    var link = event.target.closest && event.target.closest('a[href], area[href]');
    if (!link || event.defaultPrevented || String(link.getAttribute('href')).charAt(0) === '#') return;
    event.preventDefault();
    if (/^https:\/\//i.test(link.href)) tell('link', { url: link.href });
  });

  // ---- what the window around it wants to know ----
  // A field the keyboard of a phone comes up for, and where it is: the window keeps the page as it is meanwhile.
  function typed(field) {
    var there = function () { var box = field.getBoundingClientRect(); tell('typing', { top: box.top, bottom: box.bottom }); };
    field.addEventListener('focusout', function () { tell('typing', null); }, { once: true });
    if (field.matches(':focus')) there(); else field.addEventListener('focus', there, { once: true });
  }
  window.addEventListener('focusin', function (event) {
    var field = event.composedPath()[0];
    if (field.isContentEditable || field.tagName === 'TEXTAREA' || field.tagName === 'INPUT' && !/^(?:button|checkbox|radio|range|color|file|submit|reset|image)$/.test(field.type)) typed(field);
  });
  var colours = document.createElement('style');
  function theme(next) {
    colours.textContent = 'html{overscroll-behavior:contain}:root{' + Object.keys(next.colours).map(function (name) { return '--resident-' + name + ':' + next.colours[name]; }).join(';') + '}';
    document.documentElement.dataset.residentTheme = next.name;
    window.dispatchEvent(new Event('residenttheme'));
  }
  theme(boot.theme);
  document.head.appendChild(colours);
  var told = '';
  function measure() {
    var page = document.documentElement;
    var size = [Math.max(page.scrollWidth, document.body ? document.body.scrollWidth : 0), Math.max(page.scrollHeight, document.body ? document.body.scrollHeight : 0), window.innerWidth, window.innerHeight];
    if (String(size) === told) return;
    told = String(size);
    tell('size', { width: size[0], height: size[1], inWidth: size[2], inHeight: size[3] });
  }
  window.addEventListener('load', function () {
    measure();
    setTimeout(measure, 400);
    new ResizeObserver(measure).observe(document.documentElement);
    if (document.body) new ResizeObserver(measure).observe(document.body);
  });
  window.addEventListener('resize', function () { setTimeout(measure, 60); });
  var blocked = new Set();
  document.addEventListener('securitypolicyviolation', function (event) {
    var host = '';
    try { var url = new URL(event.blockedURI); if (/^(https?|wss?):$/.test(url.protocol)) host = url.host; } catch (e) {}
    if (!host || blocked.has(host) || blocked.size > 7) return;
    blocked.add(host);
    tell('blocked', { host: host });
  });
  var errors = 0;
  function broke(message, line) { if (errors++ < 3) tell('error', { message: String(message).slice(0, 300), line: line > boot.lines ? line - boot.lines : 0 }); }
  // A resize observer that has more to say next frame is reported as an error, and is none.
  window.addEventListener('error', function (event) { if (event.message && !/^ResizeObserver loop/.test(event.message)) broke(event.message, event.lineno); });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    if (reason && reason.code) return;
    broke(reason && reason.message ? reason.message : reason, 0);
  });

  port.onmessage = function (event) {
    var message = event.data;
    if (message.kind === 'pause') return pause(Boolean(message.data));
    if (message.kind === 'theme') return theme(message.data);
    var call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.code) call.reject(problem(message.code, message.error)); else call.resolve(message.value);
  };
  window.parent.postMessage({ resident: 1, run: boot.run }, '*', [channel.port2]);
  // The page finds only its own scripts in the document.
  document.currentScript.remove();
}

/** The policy a work runs under: what is inside it, and the sites the user let it through to. */
function playgroundPolicy(hosts) {
  var out = hosts.map(function (host) { return ' https://' + host; }).join('');
  var live = hosts.map(function (host) { return ' wss://' + host; }).join('');
  return "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:" + out + "; style-src 'unsafe-inline' data: blob:" + out +
    '; img-src data: blob:' + out + '; media-src data: blob:' + out + '; font-src data: blob:' + out + '; connect-src data: blob:' + out + live +
    "; worker-src data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
}

/**
 * The page with the policy and the host in front of everything it wrote. A second <html> or <head> tag in a document is
 * read as part of the one already open, so the page needs no changes; its doctype goes first, or it would be drawn in
 * the old quirks mode when it asked not to be.
 */
function playgroundDocument(source, boot, hosts) {
  var text = String(source).replace(/^\uFEFF/, '');
  var type = /^(?:\s|<!--[\s\S]*?-->|<\?[^>]*>)*<!doctype[^>]*>/i.exec(text);
  var doctype = type ? /<!doctype[^>]*>$/i.exec(type[0])[0].replace(/\s+/g, ' ') : '';
  // Its line breaks stay, so a line number in an error is a line of the page.
  var body = type ? type[0].replace(/[^\n]/g, '') + text.slice(type[0].length) : text;
  var head = function (lines) {
    var given = JSON.stringify(Object.assign({}, boot, { lines: lines })).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    return doctype + '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + playgroundPolicy(hosts) + '"><script>(' + playgroundHost.toString() + ')(' + given + ')</' + 'script>';
  };
  return head(head(0).split('\n').length - 1) + body;
}
