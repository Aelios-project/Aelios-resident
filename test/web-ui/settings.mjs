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
assert.equal(page.tagText(metaOf('VOICE_ID')), '要填');
const saved = [];
page.saveConfig = (key, text) => saved.push([key, text]);
page.pickText(metaOf('VOICE_MODEL'), 'eleven_v4');
page.pickText(metaOf('VOICE_MODEL'), 'eleven_v3');
assert.deepEqual(saved, [['VOICE_MODEL', 'eleven_v3']]);
page.config = { fields: voiceFields('openrouter') };
assert.ok(page.picksFor(metaOf('VOICE_MODEL')).includes('minimax/speech-2.8-hd'));
assert.equal(page.tagText(metaOf('VOICE_MODEL')), '要填');
assert.equal(page.tagText(metaOf('VOICE_ID')), '');
assert.equal(page.placeholderFor(metaOf('VOICE_ID')), '模型自己的');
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
  assert.equal(settings.placeholderFor(metaOf('VOICE_ID')), '还没选声音');
  assert.equal(settings.placeholderFor(metaOf('VOICE_API_KEY')), '没填');
  await settings.saveConfig('VOICE_PROVIDER', 'elevenlabs');
  assert.equal(settings.configDraft.VOICE_ID, 'eleven-voice');
  assert.equal(settings.configDraft.VOICE_MODEL, 'eleven_v3');
  assert.equal(settings.configDraft.VOICE_API_KEY, '');
  assert.equal(settings.placeholderFor(metaOf('VOICE_API_KEY')), '已填，要换就填新的');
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
assert.deepEqual(Array.from(page.CONFIG_MENU, (item) => item.id), ['aelios', 'im', 'push', 'voice', 'stickers', 'web', 'tasks', 'mcp', 'playground', 'heartbeat', 'thinking', 'custom']);
assert.deepEqual(Array.from(page.CONFIG_MENU, (item) => item.title).slice(1, 3), ['聊天渠道', '通知']);
assert.ok(page.CONFIG_MENU.every((item) => item.title), 'every row has a title');
assert.deepEqual(copy(page.SETTINGS_HOME.flatMap((group) => group.rows)).sort(), Array.from(page.CONFIG_MENU, (item) => item.id).sort(), 'the settings list shows each section once');
// IM: only the web while neither door is set up.
page.config.telegram = { from: null, bot: null, here: false, error: null, lastError: null };
page.config.wecom = { gap: 'off', allowed: [], relay: null, error: null, refused: null };
assert.equal(page.sectionSummary('im'), '只在网页上聊');
assert.ok(!page.sectionNeeds('im'));
assert.equal(page.telegramStatus(), '没接。');
// WeCom: what is missing; who is let in; someone shut out.
page.config.wecom = { gap: 'WECOM_AGENT_ID', allowed: [], relay: null, error: null, refused: null };
assert.equal(page.sectionSummary('im'), '企业微信还差AGENT_ID');
assert.match(page.wecomStatus(), /还差AgentId/);
page.config.wecom = { gap: null, allowed: ['heruser'], relay: { amr: true, mp3: true, gif: true, png: true }, error: null, refused: null };
assert.equal(page.sectionSummary('im'), '企业微信 heruser');
assert.ok(!page.sectionNeeds('im'));
page.config.wecom = { gap: null, allowed: [], relay: { amr: false }, error: null, refused: { at: Date.now(), user: 'HerUser' } };
assert.ok(page.sectionNeeds('im'));
assert.match(page.wecomStatus(), /没装转码/);
assert.match(page.wecomStatus(), /挡下了账号 HerUser/);
assert.equal(page.viaLabel('wecom'), '企业微信');
// Telegram: the bot and whether its messages come here; both doors on one line.
page.config.wecom = { gap: null, allowed: ['heruser'], relay: { amr: true }, error: null, refused: null };
page.config.telegram = { from: 'page', bot: 'my_bot', here: false, error: null, lastError: null };
assert.ok(page.sectionNeeds('im'));
assert.equal(page.sectionSummary('im'), 'Telegram 没接好 · 企业微信 heruser');
assert.match(page.telegramStatus(), /@my_bot.*重新接一次/);
page.config.telegram = { from: 'cloudflare', bot: 'my_bot', here: true, error: null, lastError: null };
assert.ok(!page.sectionNeeds('im'));
assert.equal(page.sectionSummary('im'), 'Telegram @my_bot · 企业微信 heruser');
assert.match(page.telegramStatus(), /接好了：@my_bot（token 在 Cloudflare 里）/);
page.config.telegram = { from: 'page', bot: null, here: false, error: 'Telegram 不认这个 token：Unauthorized', lastError: null };
assert.equal(page.telegramStatus(), 'Telegram 不认这个 token：Unauthorized');
assert.equal(page.metaOf('WECOM_STICKERS').def, 'off', 'stickers on WeCom are off unless turned on');
assert.equal(page.metaOf('WECOM_STICKER_BACKGROUND').def, '#EDEDED', 'a see-through sticker background is filled with the light chat grey');
const imGroup = page.CONFIG_GROUPS.find((group) => group.id === 'im');
assert.deepEqual(JSON.parse(JSON.stringify(imGroup.fields.filter((meta) => meta.door).map((meta) => [meta.key, meta.door]))), [['TG_BOT_TOKEN', 'telegram'], ['WECOM_ALLOWED', 'wecom']]);
page.config.telegram = { from: null, bot: null, here: false, error: null, lastError: null };
console.log('PASS the IM section: Telegram and WeCom side by side, each saying how it stands');
assert.equal(page.sectionSummary('voice'), '还差声音');
assert.ok(page.sectionNeeds('voice'));
assert.equal(page.tagText(metaOf('VOICE_ID')), '要填');
assert.equal(page.sectionSummary('stickers'), '开 · 2 个包');
assert.equal(page.sectionSummary('heartbeat'), '不主动找 · 心跳 3 次');
assert.equal(page.tagText(page.metaOf('TG_ALLOWED')), 'Cloudflare：TG_ALLOWED');
page.config.voice = { hears: 'whisper', gap: null };
assert.equal(page.sectionSummary('voice'), 'ElevenLabs · 你发语音才回语音');
assert.match(page.voiceStatus(), /用 ElevenLabs 说话，你发语音才回语音/);
assert.equal(page.helpFor(metaOf('VOICE_ID')), '从 ElevenLabs 的声音库复制 voice id，自己克隆的也行。');
assert.doesNotMatch(page.voiceStatus(), /Gateway/);
page.config.voice = { hears: 'whisper', gap: null, keyFrom: 'aelios' };
assert.match(page.voiceStatus(), /key 用 AI Gateway「aelios」里存的/);
assert.match(page.helpFor(metaOf('VOICE_API_KEY')), /^空着就用 AI Gateway「aelios」的 Provider Keys/);
assert.match(page.helpFor(metaOf('VOICE_API_KEY')), /到「供应商」里改「AI Gateway 的名字」/);
// The gateway's name has one place: first in 供应商, not behind 更多设置, empty with a grey default.
const providers = page.CONFIG_GROUPS.find((group) => group.id === 'custom');
assert.equal(providers.title, '供应商');
assert.equal(providers.fields[0].key, 'AI_GATEWAY_ID');
assert.ok(!providers.fields[0].more);
assert.equal(page.CONFIG_GROUPS.filter((group) => group.fields.some((meta) => meta.key === 'AI_GATEWAY_ID')).length, 1);
assert.equal(page.placeholderFor(providers.fields[0]), 'default');
assert.equal(page.sectionSummary('custom'), 'Gateway default');
page.view = 'config';
page.openSection('voice');
assert.equal(page.sectionTitle(), '语音');
assert.equal(page.hasMore(voiceGroup), true);
page.configBack();
assert.equal(page.configSection, '');
assert.equal(page.sectionTitle(), '设置');
page.fillDrafts();
page.configBack();
assert.equal(page.view, 'chat');
console.log('PASS the settings page opens on a list with a line of state per section; back goes one step at a time');
{
  const mcpSection = html.slice(html.indexOf('<!-- other MCP servers -->'), html.indexOf('<!-- stickers -->'));
  assert.match(mcpSection, /@click="addMcp\(\)"/);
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
  settings.configBack();
  finish({ servers: [unrelated], authUrl });
  await pending;
  assert.deepEqual(redirects, [authUrl]);
  delete context.window.location;
}
console.log('PASS the MCP address form opens only the requested server’s sign-in and stays put if the user leaves the section');
// "Apply to all residents" is a one-time copy: the preview names who will be overwritten, then the same item is
// posted once. Unsaved edits are not copied.
assert.match(html, /applyConfigToAll\(meta\)/);
{
  const settings = vm.runInContext('testPage()', context);
  const meta = { key: 'WEB_FETCH_MODEL', label: '读网页用的模型' };
  settings.config = { fields: [{ key: 'WEB_FETCH_MODEL', kind: 'text', value: 'model-a', fromWorker: '', applyAll: true }] };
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
    await settings.applyConfigToAll(meta);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], '/web/residents/apply-all?key=WEB_FETCH_MODEL');
    assert.equal(calls[0][1], undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['/web/residents/apply-all', { key: 'WEB_FETCH_MODEL' }]);
    assert.match(asked, /会覆盖这些住户自己的设置：麻薯/);
    assert.match(asked, /会新增到：默默/);
    assert.match(asked, /之后各住户各自独立/);
    assert.match(notes[0], /已应用到全部 2 个其他住户/);

    calls.length = 0;
    settings.configDraft.WEB_FETCH_MODEL = 'unsaved-model';
    await settings.applyConfigToAll(meta);
    assert.equal(calls.length, 0, 'an unsaved draft is not copied');
    assert.match(notes[1], /先保存这一项/);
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
  assert.equal(settings.idleNote(flex), '现在用的 openrouter/openai/gpt-6.2-sol 没有这个，照平常发。');
  assert.equal(settings.idleNote(effort), '');
  show({ model: 'openrouter/openai/gpt-5.6-sol-pro', pro: false, flex: true, refused: false });
  assert.match(settings.idleNote(pro), /本来就是 pro/);
  show({ model: 'custom-x/gpt-5.6-sol', pro: true, flex: true, refused: true });
  assert.match(settings.idleNote(pro), /custom-x\/gpt-5\.6-sol 这条中转没接住/);
  show({ model: 'anthropic/claude-opus-5.6', pro: false, flex: false, refused: false }, 'off');
  assert.equal(settings.idleNote(pro), '', 'nothing to say about a setting that is off');
  settings.config = { fields: [] };
  assert.equal(settings.idleNote(pro), '');
}
console.log('PASS a GPT setting that is on says when the model in use cannot take it');
