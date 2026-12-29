import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, page, copy } from "./harness.mjs";

const voiceFields = (provider, model = '') => [
  { key: 'VOICE_PROVIDER', kind: 'choice', value: provider, fromWorker: '', choices: ['off', 'elevenlabs', 'cartesia', 'openrouter'] },
  { key: 'VOICE_MODEL', kind: 'text', value: model, fromWorker: '' },
  { key: 'VOICE_ID', kind: 'text', value: '', fromWorker: '' },
  { key: 'VOICE_REPLY', kind: 'choice', value: '', fromWorker: '', choices: ['mirror', 'always', 'tool'] },
  { key: 'VOICE_BASE_URL', kind: 'text', value: '', fromWorker: '' },
  { key: 'AI_GATEWAY_ID', kind: 'text', value: '', fromWorker: '' }
];
const voiceGroup = page.CONFIG_GROUPS.find((group) => group.id === 'voice');
const metaOf = (key) => voiceGroup.fields.find((meta) => meta.key === key);
page.config = { fields: voiceFields('') };
assert.equal(page.shown(metaOf('VOICE_PROVIDER')), true);
assert.equal(page.shown(metaOf('VOICE_MODEL')), false);
page.config = { fields: voiceFields('elevenlabs') };
assert.equal(page.shown(metaOf('VOICE_MODEL')), true);
assert.ok(page.picksFor(metaOf('VOICE_MODEL')).includes('eleven_v3'));
assert.equal(page.textInEffect(metaOf('VOICE_MODEL')), 'eleven_v4');
assert.equal(page.missing(metaOf('VOICE_ID')), true);
const saved = [];
page.saveConfig = (key, text) => saved.push([key, text]);
page.pickText(metaOf('VOICE_MODEL'), 'eleven_v4');
page.pickText(metaOf('VOICE_MODEL'), 'eleven_v3');
assert.deepEqual(saved, [['VOICE_MODEL', 'eleven_v3']]);
page.config = { fields: voiceFields('openrouter') };
assert.ok(page.picksFor(metaOf('VOICE_MODEL')).includes('minimax/speech-2.8-hd'));
assert.equal(page.missing(metaOf('VOICE_MODEL')), true);
assert.equal(page.missing(metaOf('VOICE_ID')), false);
assert.equal(page.placeholderFor(metaOf('VOICE_ID')), '模型默认');
console.log('PASS voice settings show once a provider is picked, with that provider\'s models to pick from');
{
  const settings = vm.runInContext('testPage()', context);
  const configFor = (provider) => {
    const filled = provider === 'elevenlabs';
    const fields = voiceFields(provider, filled ? 'eleven_v3' : '');
    fields.find(field => field.key === 'VOICE_ID').value = filled ? 'eleven-voice' : '';
    fields.push({ key: 'VOICE_API_KEY', kind: 'secret', value: '', fromWorker: '', saved: filled, workerHas: false });
    return { fields, voice: { gap: filled ? null : 'VOICE_API_KEY' } };
  };
  settings.config = configFor('elevenlabs');
  settings.fillDrafts();
  settings.configDraft = { ...settings.configDraft, VOICE_ID: 'unsaved-voice', VOICE_MODEL: 'unsaved-model', VOICE_API_KEY: 'unsaved-key', AI_GATEWAY_ID: 'keep-this' };
  settings.configError.VOICE_ID = 'old provider error';
  settings.notify = () => {};
  settings.loadLetter = async () => {};
  settings.api = async (path, { body }) => {
    assert.equal(path, '/web/config');
    assert.equal(body.key, 'VOICE_PROVIDER');
    return configFor(body.text);
  };
  await settings.saveConfig('VOICE_PROVIDER', 'cartesia');
  assert.equal(settings.configDraft.VOICE_ID, '');
  assert.equal(settings.configDraft.VOICE_MODEL, '');
  assert.equal(settings.configDraft.VOICE_API_KEY, '');
  assert.equal(settings.configDraft.AI_GATEWAY_ID, 'keep-this');
  assert.equal(settings.configError.VOICE_ID, '');
  assert.equal(settings.placeholderFor(metaOf('VOICE_ID')), '未选择');
  assert.equal(settings.placeholderFor(metaOf('VOICE_API_KEY')), '未设置');
  await settings.saveConfig('VOICE_PROVIDER', 'elevenlabs');
  assert.equal(settings.configDraft.VOICE_ID, 'eleven-voice');
  assert.equal(settings.configDraft.VOICE_MODEL, 'eleven_v3');
  assert.equal(settings.configDraft.VOICE_API_KEY, '');
  assert.equal(settings.placeholderFor(metaOf('VOICE_API_KEY')), '已设置');
  settings.api = async (path, { body }) => {
    assert.equal(path, '/web/config');
    assert.deepEqual(copy(body), { key: 'VOICE_ID', text: 'new-voice', provider: 'elevenlabs' });
    const config = configFor('elevenlabs');
    config.fields.find(field => field.key === 'VOICE_ID').value = body.text;
    return config;
  };
  await settings.saveConfig('VOICE_ID', 'new-voice');
  assert.equal(settings.configError.VOICE_ID, '');
  assert.equal(settings.configDraft.VOICE_ID, 'new-voice');
}
console.log('PASS switching voice providers loads only their own saved profile and keeps keys out of input fields');
page.config = { fields: [...voiceFields('elevenlabs'), { key: 'STICKERS', kind: 'choice', value: '', fromWorker: '', choices: ['on', 'off'] }, { key: 'TG_ALLOWED', kind: 'text', value: '', fromWorker: '@her' }], voice: { hears: 'whisper', gap: 'VOICE_ID' } };
page.stickers = { on: true, packs: [{ id: 'a' }, { id: 'b' }], left: 0 };
// Everything there is has one row, and only one: on its page (who it is) or in settings, a section or a page of its own.
// What is used while talking is behind the + instead.
{
  const ids = (home) => Array.from(page.HOME[home].flat(), (row) => row.id);
  assert.deepEqual(ids('profile'), ['persona', 'aelios', 'letter', 'heartbeat', 'voice', 'kept', 'stickers']);
  assert.deepEqual(ids('settings'), ['search', 'threads', 'usage', 'im', 'push', 'web', 'mcp', 'boxes']);
  const rows = [...page.HOME.profile.flat(), ...page.HOME.settings.flat()];
  assert.ok(rows.every((row) => row.title), 'every row has a title');
  const elsewhere = { model: 'the picker', tasks: 'the threads page', identity: 'its name on its page', theme: 'a row of its own in settings', playground: 'the +' };
  for (const group of page.CONFIG_GROUPS) assert.equal(rows.filter((row) => row.id === group.id).length, elsewhere[group.id] ? 0 : 1, group.id);
  const keys = page.CONFIG_GROUPS.flatMap((group) => Array.from(group.fields, (meta) => meta.key));
  assert.equal(new Set(keys).size, keys.length, 'a setting is in one place');
  const times = (what) => html.split(what).length - 1;
  assert.deepEqual([times('@click="openPicker()"'), times('@click="enableMemory()"')], [1, 2], 'the model: under the name; memory for it where the chat and its page say it has none');
  assert.deepEqual([times('@click="openProfile()"'), times('@click="openSettingsHome()"')], [1, 1], 'its picture opens who it is, the dots settings');
  const tiles = html.slice(html.indexOf('<div class="tiles">'), html.indexOf('x-if="panelTab === \'stickers\'"'));
  for (const what of ['startCall()', "openSection('playground')", 'handoff()', 'newWindow()']) assert.ok(tiles.includes(`@click="${what}"`) && times(`@click="${what}"`) === 1, `${what}: behind the +, and only there`);
}
// Back goes to where a thing was opened from: the page its row is on, or the chat. Never two pages, and always a way back.
{
  const open = async (paned) => {
    const page = vm.runInContext('testPage()', context);
    page.authed = true;
    page.paned = paned;
    page.api = async () => ({ ok: true, text: '', versions: [], tasks: [], threads: [], totals: {}, rows: [] });
    page.notify = () => {};
    page.loadConfig = async () => {};
    page.scrollSoon = () => {};
    return page;
  };
  const look = (page) => [page.onHome('profile'), page.onHome('settings')];
  const back = async (page) => { page.goBack(); page.atChat(); await new Promise((done) => setTimeout(done)); };
  for (const paned of [false, true]) {
    for (const home of ['profile', 'settings']) {
      for (const id of [...page.HOME[home].flat().map((row) => row.id), ...(home === 'settings' ? ['theme'] : [])]) {
        const page = await open(paned);
        await page.openHome(home);
        await page.openRow(id);
        const own = [home === 'profile', home === 'settings'];
        assert.equal(page.rowOf(), id);
        assert.deepEqual(look(page), paned ? own : [false, false], `${id}: its page is beside it on a wide screen, and only that one`);
        assert.equal(page.backHere(), !paned, `${id}: one way back`);
        await back(page);
        assert.equal(page.view, paned ? 'chat' : home, `${id}: back`);
        if (!paned) await back(page);
        assert.deepEqual([page.view, page.homeNow], ['chat', '']);
      }
    }
    // Opened from the chat: a page by itself, that goes back to the chat at once.
    for (const show of [(p) => p.openSection('playground'), (p) => p.openSection('stickers'), (p) => p.openSection('tasks'), (p) => p.openSettings(), (p) => { p.view = 'thread'; }]) {
      const page = await open(paned);
      await show(page);
      assert.deepEqual([page.rowOf(), page.backHere(), ...look(page)], ['', true, false, false]);
      await back(page);
      assert.equal(page.view, 'chat', String(show));
    }
    // The threads' settings, and a thread from the list, go back to the list first.
    for (const step of ['tasks', 'thread']) {
      const page = await open(paned);
      await page.openHome('settings');
      await page.openRow('threads');
      if (step === 'tasks') await page.openSection('tasks'); else page.view = 'thread';
      assert.deepEqual([page.rowOf(), page.backHere()], ['threads', true]);
      await back(page);
      assert.equal(page.view, 'threads');
    }
  }
  // Side by side, each page starts with the row that was open last on it.
  const wide = await open(true);
  const opened = [];
  wide.openSection = async (id) => { opened.push(id); wide.view = 'config'; wide.configSection = id; };
  wide.openSettings = async () => { opened.push('persona'); wide.view = 'persona'; };
  await wide.openProfile();
  await wide.openRow('voice');
  await wide.openSettingsHome();
  await wide.openRow('im');
  await wide.openProfile();
  await wide.openSettingsHome();
  assert.deepEqual(opened, ['persona', 'voice', 'im', 'voice', 'im']);
  assert.match(html, /x-effect="[^"]*atChat\(\)/, 'being in the chat again is noticed by the page itself');
  // A persona written from the chat's own hint comes back to the chat when it is saved; left before that, nothing moves.
  const hint = await open(false);
  await hint.openSettings();
  hint.api = async () => ({ text: '新的', versions: [] });
  hint.personaDraft = '新的';
  await hint.savePersona();
  assert.equal(hint.view, 'chat');
  await hint.openSettings();
  hint.personaDraft = '新的';
  const saving = hint.savePersona();
  hint.view = 'file';
  await saving;
  assert.equal(hint.view, 'file');
}
console.log('PASS its page and settings have a row for each thing, once; the playground, a letter and a new window are behind the +');
// What a row says on the right: only what is in the way, or the one thing worth a glance.
page.aelios = true;
page.model = { ...page.model, memoryOff: false };
page.config.telegram = { from: null, bot: null, here: false, error: null, lastError: null };
page.config.wecom = { gap: 'off', allowed: [], relay: null, error: null, refused: null };
assert.equal(page.rowText('im'), '');
assert.ok(!page.sectionNeeds('im'));
assert.equal(page.telegramStatus(), '');
page.config.wecom = { gap: 'WECOM_AGENT_ID', allowed: [], relay: null, error: null, refused: null };
assert.equal(page.rowText('im'), '未完成');
assert.match(page.wecomStatus(), /缺少AgentId/);
page.config.wecom = { gap: null, allowed: [], relay: { amr: false }, error: null, refused: { at: Date.now(), user: 'HerUser' } };
assert.ok(page.sectionNeeds('im'));
assert.match(page.wecomStatus(), /未安装语音转码/);
assert.match(page.wecomStatus(), /收到成员 HerUser 的消息/);
assert.equal(page.viaLabel('wecom'), '企业微信');
page.config.telegram = { from: 'page', bot: 'my_bot', here: false, error: null, lastError: null };
assert.match(page.telegramStatus(), /@my_bot.*重新连接/);
page.config.telegram = { from: 'page', bot: null, here: false, error: 'Telegram Token 无效：Unauthorized', lastError: null };
assert.equal(page.telegramStatus(), 'Telegram Token 无效：Unauthorized');
assert.equal(page.metaOf('WECOM_STICKERS').def, 'off', 'stickers on WeCom are off unless turned on');
assert.equal(page.metaOf('WECOM_STICKER_BACKGROUND').def, '#EDEDED', 'a see-through sticker background is filled with the light chat grey');
const imGroup = page.CONFIG_GROUPS.find((group) => group.id === 'im');
assert.deepEqual(JSON.parse(JSON.stringify(imGroup.fields.filter((meta) => meta.door).map((meta) => [meta.key, meta.door]))), [['TG_BOT_TOKEN', 'telegram'], ['WECOM_ALLOWED', 'wecom']]);
page.config.telegram = { from: null, bot: null, here: false, error: null, lastError: null };
page.config.wecom = { gap: 'off', allowed: [], relay: null, error: null, refused: null };
assert.equal(page.rowText('voice'), '未完成');
assert.ok(page.sectionNeeds('voice'));
assert.equal(page.voiceStatus(), '请填写音色后使用语音。');
page.config.voice = { hears: 'whisper', gap: null };
assert.equal(page.rowText('voice'), 'ElevenLabs');
assert.equal(page.voiceStatus(), '', 'nothing is said when nothing is in the way');
page.aelios = false;
assert.equal(page.rowText('aelios'), '未连接');
page.aelios = true;
page.model.memoryOff = true;
assert.equal(page.rowText('aelios'), '当前模型不可用');
page.model.memoryOff = false;
assert.equal(page.rowText('aelios'), '');
console.log('PASS a row says what is in the way, and nothing when nothing is');
assert.equal(page.helpFor(metaOf('VOICE_ID')), '填写 ElevenLabs 音色库中的 Voice ID，支持自己克隆的音色。');
assert.match(page.helpFor(page.metaOf('TG_ALLOWED')), /当前使用 Cloudflare 中的 TG_ALLOWED。$/, 'where a value not saved here comes from is in the help');
page.config.voice = { hears: 'whisper', gap: null, keyFrom: 'aelios' };
assert.match(page.helpFor(metaOf('VOICE_API_KEY')), /^留空时使用 AI Gateway「aelios」的 Provider Keys/);
assert.match(page.helpFor(metaOf('VOICE_API_KEY')), /在「联网」中修改 AI Gateway 名称/);
assert.equal(page.placeholderFor(page.metaOf('AI_GATEWAY_ID')), 'default');
// How a setting is shown: on or off is a switch, a few values are a list, the rest is a box.
{
  const settings = vm.runInContext('testPage()', context);
  const field = (key, kind, choices) => ({ key, kind, value: '', fromWorker: '', choices });
  settings.config = { fields: [field('ALARMS', 'choice', ['on', 'off']), field('WEB_SEARCH', 'choice', ['on', 'off', 'exa']), field('HEARTBEAT', 'text'), field('QUIET_HOURS', 'text'), field('TIME_ZONE', 'text')] };
  assert.deepEqual(['ALARMS', 'WEB_SEARCH', 'HEARTBEAT', 'QUIET_HOURS', 'TIME_ZONE', 'NOPE'].map((key) => settings.controlOf(settings.metaOf(key))), ['switch', 'choice', 'choice', 'hours', 'text', '']);
  const set = [];
  settings.saveConfig = (key, text) => set.push([key, text]);
  settings.flip(settings.metaOf('ALARMS'));
  settings.pickOption(settings.metaOf('HEARTBEAT'), '5');
  settings.pickOption(settings.metaOf('WEB_SEARCH'), 'exa');
  settings.flipHours(settings.metaOf('QUIET_HOURS'));
  assert.deepEqual(set, [['ALARMS', 'on'], ['HEARTBEAT', '5'], ['WEB_SEARCH', 'exa'], ['QUIET_HOURS', 'off']]);
  settings.config.fields[2].value = '7';
  assert.deepEqual(copy(settings.optionsOf(settings.metaOf('HEARTBEAT'))), ['0', '1', '3', '5', '10', '7'], 'a value set by hand is in the list too');
  // What is set for a model shows only while such a model is in use.
  settings.config = { fields: ['CACHE_TTL', 'IMAGE_GENERATION', 'GEMINI_FRAMING', 'GPT_PRO', 'GPT_ASIDE'].map((key) => field(key, 'choice', ['on', 'off'])), gpt: { pro: false, flex: false } };
  const shown = (model) => { settings.model.model = model; return copy(settings.plainFields(settings.groupOf('model')).map((meta) => meta.key)); };
  assert.deepEqual(shown('anthropic/claude-opus-5.6'), ['CACHE_TTL']);
  for (const kimi of ['custom-kc/k3.2-flash', 'moonshot/kimi-k3', 'openrouter/moonshotai/kimi-k3:floor']) assert.deepEqual(shown(kimi), ['CACHE_TTL'], kimi);
  for (const other of ['moonshot/kimi-k2.6', '@cf/moonshotai/kimi-k3', 'agy/kimi-k3']) assert.deepEqual(shown(other), [], other);
  assert.deepEqual(shown('chatgpt/gpt-6.3-astra'), ['IMAGE_GENERATION']);
  assert.deepEqual(shown('google/gemini-4-pro'), ['GEMINI_FRAMING']);
  assert.deepEqual(shown('agy/gemini-4-neon-high'), []);
  settings.config.gpt = { model: 'chatgpt/gpt-6.3-astra', aside: true };
  assert.deepEqual(shown('chatgpt/gpt-6.3-astra'), ['GPT_ASIDE', 'IMAGE_GENERATION']);
  assert.equal(settings.controlOf(settings.metaOf('GPT_ASIDE')), 'switch');
  assert.deepEqual(shown('custom-x/deepseek-chat'), [], 'no stale GPT switch while the next config is loading');
  settings.config.gpt.pro = true;
  assert.deepEqual(shown('openai/gpt-5.6-sol'), ['GPT_PRO']);
}
console.log('PASS a switch, a list or a box by what a setting takes; the model\'s own settings show for that model only');
// Moving about: a section goes back to the resident's page, the threads' settings to the threads; what was typed and
// not saved is asked about; beside the list on a wide screen only a page opened from another has a way back.
{
  const settings = vm.runInContext('testPage()', context);
  settings.api = async () => ({ fields: [{ key: 'AELIOS_URL', kind: 'text', value: '', fromWorker: '' }], residents: [], packs: [] });
  settings.scrollSoon = () => {};
  settings.homeNow = 'profile';
  await settings.openSection('voice');
  assert.equal(settings.sectionTitle(), '语音');
  assert.equal(settings.hasMore(voiceGroup), false, 'nothing behind 更多 that this Worker does not have');
  assert.equal(settings.rowOf(), 'voice');
  settings.goBack();
  assert.equal(settings.view, 'profile');
  settings.goBack();
  assert.equal(settings.view, 'chat');
  let threads = 0;
  settings.openThreads = () => { threads += 1; settings.view = 'threads'; };
  await settings.openSection('tasks');
  assert.equal(settings.rowOf(), 'threads');
  settings.goBack();
  assert.equal(threads, 1);
  await settings.openSection('aelios');
  settings.configDraft.AELIOS_URL = 'https://typed.example';
  const originalConfirm = context.confirm;
  let asked = 0;
  context.confirm = () => { asked += 1; return false; };
  settings.goBack();
  assert.deepEqual([asked, settings.view], [1, 'config'], 'stays when told to');
  settings.openRow('voice');
  assert.deepEqual([asked, settings.configSection], [2, 'aelios']);
  settings.authed = true;
  await settings.switchResident('b');
  settings.openGroup('g');
  assert.deepEqual([asked, settings.resident, settings.view, settings.configDraft.AELIOS_URL], [4, 'default', 'config', 'https://typed.example'], 'nor is it lost to another resident or a group');
  assert.ok(html.includes('@keydown.enter.prevent="configDirty(meta.key) && saveConfig('), 'Enter in a key left as it is does not clear it');
  context.confirm = () => { asked += 1; return true; };
  settings.goBack();
  assert.equal(settings.view, 'profile');
  context.confirm = originalConfirm;
  settings.paned = true;
  await settings.openSection('aelios');
  assert.equal(settings.backHere(), false);
  await settings.openSection('tasks');
  assert.equal(settings.backHere(), true);
}
console.log('PASS back goes to where a page was opened from, and what is not saved is asked about once');
{
  const mcpSection = html.slice(html.indexOf(`x-if="configSection === 'mcp'"`), html.indexOf(`x-if="configSection === 'stickers'"`));
  assert.match(mcpSection, /@submit\.prevent="addMcp\(\)"/);
  assert.doesNotMatch(mcpSection, /ElevenLabs/i);

  const settings = vm.runInContext('testPage()', context);
  settings.view = 'config';
  settings.configSection = 'mcp';
  const draft = { name: '', url: 'https://mcp.example/server', key: '' };
  const unrelated = { id: 'other', authUrl: 'https://other.example/authorize' };
  const authUrl = 'https://mcp.example/authorize';
  const redirects = [];
  context.window.location = { assign: (url) => redirects.push(url) };
  settings.mcpDraft = { ...draft };
  settings.api = async (path, options) => {
    assert.equal(path, '/web/mcp');
    assert.equal(options.method, 'POST');
    assert.deepEqual(copy(options.body), draft);
    return { servers: [unrelated, { id: 'mcp', authUrl }], authUrl };
  };
  await settings.addMcp();
  assert.deepEqual(redirects, [authUrl]);
  assert.equal(settings.mcpDraft.url, '');
  assert.equal(settings.mcpBusy, '');

  settings.mcpDraft = { ...draft };
  settings.api = async () => ({ servers: [unrelated], authUrl: null });
  await settings.addMcp();
  assert.deepEqual(redirects, [authUrl]);

  settings.mcpDraft = { ...draft };
  let finish;
  settings.api = () => new Promise((resolve) => { finish = resolve; });
  const pending = settings.addMcp();
  settings.view = 'profile';
  finish({ servers: [unrelated], authUrl });
  await pending;
  assert.deepEqual(redirects, [authUrl]);
  delete context.window.location;
}
console.log('PASS the MCP address form opens only the requested server’s sign-in and stays put if the user leaves the section');
// "Apply to all residents" is a one-time copy: the preview names who will be overwritten, then the same item is
// posted once. Unsaved edits are not copied.
assert.match(html, /x-show="sharedHere\(\)\.length"[^>]* @click="applySection\(\)"/);
{
  const settings = vm.runInContext('testPage()', context);
  settings.config = { fields: [{ key: 'WEB_FETCH_MODEL', kind: 'text', value: 'model-a', fromWorker: '', applyAll: true }] };
  settings.configSection = 'web';
  settings.residents.list = [{ id: 'default' }];
  assert.equal(settings.sharedHere().length, 0, 'nobody else to give it to');
  settings.residents.list = [{ id: 'default' }, { id: 'mochi' }, { id: 'momo' }];
  settings.configDraft = { WEB_FETCH_MODEL: 'model-a' };
  const calls = [];
  const notes = [];
  settings.api = async (path, options) => {
    calls.push([path, options && options.body]);
    return { residents: [{ id: 'mochi', name: '麻薯', overwritten: true }, { id: 'momo', name: '默默', overwritten: false }] };
  };
  settings.notify = (text) => notes.push(text);
  let asked = '';
  const originalConfirm = context.confirm;
  context.confirm = (text) => { asked = text; return true; };
  try {
    await settings.applySection();
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], '/web/residents/apply-all?key=WEB_FETCH_MODEL');
    assert.equal(calls[0][1], undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['/web/residents/apply-all', { key: 'WEB_FETCH_MODEL' }]);
    assert.match(asked, /现有设置将被覆盖：麻薯/);
    assert.match(asked, /新增到：默默/);
    assert.match(asked, /网页摘要模型/);
    assert.match(notes[0], /已应用到其他 2 个住户/);

    calls.length = 0;
    settings.configDraft.WEB_FETCH_MODEL = 'unsaved-model';
    await settings.applySection();
    assert.equal(calls.length, 0, 'an unsaved draft is not copied');
    assert.match(notes[1], /请先保存更改/);
  } finally {
    context.confirm = originalConfirm;
  }
}
console.log('PASS apply to all residents: the confirmation lists who is overwritten, then one copy is posted');

{
  const settings = vm.runInContext('testPage()', context);
  const [pro, flex, effort] = ['GPT_PRO', 'GPT_FLEX', 'THINKING_EFFORT'].map((key) => settings.CONFIG_GROUPS ? settings.metaOf(key) : page.metaOf(key));
  const show = (gpt, on = 'on') => { settings.config = { fields: ['GPT_PRO', 'GPT_FLEX'].map((key) => ({ key, kind: 'choice', value: on, fromWorker: '', choices: ['off', 'on'] })), gpt }; };
  show({ model: 'openrouter/openai/gpt-6.2-sol', pro: true, flex: false, refused: false });
  assert.equal(settings.idleNote(pro), '');
  assert.equal(settings.idleNote(flex), '当前模型不支持，按普通模式发送');
  assert.equal(settings.idleNote(effort), '');
  show({ model: 'openrouter/openai/gpt-5.6-sol-pro', pro: false, flex: true, refused: false });
  assert.match(settings.idleNote(pro), /已是 Pro 版本/);
  show({ model: 'custom-x/gpt-5.6-sol', pro: true, flex: true, refused: true });
  assert.match(settings.idleNote(pro), /中转服务未响应/);
  show({ model: 'anthropic/claude-opus-5.6', pro: false, flex: false, refused: false }, 'off');
  assert.equal(settings.idleNote(pro), '', 'nothing to say about a setting that is off');
  settings.config = { fields: [] };
  assert.equal(settings.idleNote(pro), '');
}
console.log('PASS a GPT setting that is on says when the model in use cannot take it');

{
  // How hard to think: a slider with the levels the model takes, on its own default until it is moved.
  const settings = vm.runInContext('testPage()', context);
  const meta = settings.metaOf('THINKING_EFFORT');
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  const set = (value, efforts = levels) => { settings.config = { fields: [{ key: meta.key, kind: 'choice', value, fromWorker: '', choices: ['auto', 'none', 'minimal', ...levels] }], efforts }; };
  const at = () => [settings.stepSet(meta), settings.stepAt(meta), settings.stepLabel(meta)];
  set('');
  assert.deepEqual([settings.shown(meta), settings.controlOf(meta), ...at()], [true, 'steps', false, 2, '模型默认']);
  set('xhigh');
  assert.deepEqual(at(), [true, 3, '超高']);
  set('xhigh', ['low', 'medium', 'high']);
  assert.deepEqual(at(), [true, 2, '高'], 'a level this model lacks shows as the nearest below');
  set('none');
  assert.deepEqual(at(), [true, 0, '低']);
  set('high', []);
  assert.equal(settings.shown(meta), false, 'not there for a model without one');
  set('high');
  assert.equal(settings.idleNote(meta), '');
  settings.config.effortRefused = true;
  assert.equal(settings.idleNote(meta), '当前模型不支持，按默认强度发送');
  const saved = [];
  settings.saveConfig = async (key, value) => { saved.push([key, value]); };
  set('');
  settings.stepTo(meta, '0');
  settings.stepTo(meta, '1');
  settings.stepTo(meta, '2');
  assert.deepEqual(at(), [true, 2, '高'], 'follows the finger');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual([saved, settings.sliding], [[['THINKING_EFFORT', 'high']], null], 'saved once it rests, the middle too');
  // Moved while another save is under way: kept, and saved after it.
  settings.configBusy = 'WEB_PUSH';
  settings.stepTo(meta, '4');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual([saved.length, ...at()], [1, true, 4, '最高']);
  settings.configBusy = '';
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual([saved.at(-1), settings.sliding], [['THINKING_EFFORT', 'max'], null]);
  // Another resident by then: not saved there.
  settings.stepTo(meta, '0');
  settings.resident = 'two';
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(saved.length, 2);
  settings.resident = 'default';
  settings.sliding = null;
  set('high');
  settings.stepReset(meta);
  assert.deepEqual(saved.at(-1), ['THINKING_EFFORT', '']);
}
console.log('PASS how hard to think is a slider over the levels the model takes');
