import assert from "node:assert/strict";
import { WORKER, MOCK, SECRET, sleep, log, sent, post, resend, web, waitForSends, fillChat, step } from "./helpers.mjs";

export async function main() {
  await fetch(`${MOCK}/__reset`);

  await step("wrong secret is rejected", async () => {
    const { status } = await post("hi", { secret: "nope" });
    assert.equal(status, 401);
  });

  await step("strangers and group chats get no answer", async () => {
    const before = (await sent()).length;
    assert.equal((await post("hi", { username: "stranger", chatId: 7 })).status, 200);
    assert.equal((await post("hi", { chatType: "group" })).status, 200);
    await sleep(2500);
    assert.equal((await sent()).length, before);
  });

  let first;
  await step("a message gets two bubbles, with the time stamp the model saw", async () => {
    const before = (await sent()).length;
    const { status, update } = await post("你好");
    first = update;
    assert.equal(status, 200);
    const out = await waitForSends(before, 2);
    assert.match(out[0], /^收到：\[\d\d-\d\d 周. \d\d:\d\d\] 你好$/);
    assert.equal(out[1], "这是第二个气泡。");
  });

  await step("typing indicator was sent", async () => {
    const typing = (await log()).filter((e) => e.kind === "tg.sendChatAction");
    assert.ok(typing.length >= 1);
  });

  await step("Telegram resending the same update does not answer twice", async () => {
    const before = (await sent()).length;
    await resend(first);
    await sleep(3000);
    assert.equal((await sent()).length, before);
  });

  await step("the Aelios boot packet is in the system prompt: the diary, without precious notes or the glossary", async () => {
    const before = (await sent()).length;
    await post("开机包");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /^开机包在，第 \d+ 次取的。$/);
    const boot = (await log()).filter((e) => e.kind === "aelios.boot");
    assert.ok(boot.length >= 1);
    assert.equal(boot[0].auth, "Bearer test-key");
    assert.match(boot[0].query, /namespace=test-space/);
  });

  await step("memory_recall reaches Aelios and the answer uses it", async () => {
    const before = (await sent()).length;
    await post("帮我查记忆");
    const out = await waitForSends(before, 1);
    assert.match(out[0], /^我查到了：/);
    assert.ok(out[0].includes("mem-birthday") && out[0].includes("她的生日在春天"), out[0]);
    const recall = (await log()).filter((e) => e.kind === "aelios.recall").at(-1);
    assert.equal(recall.body.namespace, "test-space");
    assert.equal(recall.auth, "Bearer test-key");
  });

  await step("memory_remember saves through Aelios' MCP", async () => {
    const before = (await sent()).length;
    await post("这个记一下");
    const [out] = await waitForSends(before, 1);
    assert.ok(out.includes("mem-new"), out);
    const call = (await log()).filter((e) => e.kind === "aelios.mcp").at(-1);
    assert.equal(call.auth, "Bearer test-key");
    assert.equal(call.body.method, "tools/call");
    assert.equal(call.body.params.name, "remember");
    assert.deepEqual(call.body.params.arguments, { content: "她喜欢春天", namespace: "test-space" });
  });

  await step("the notebook is read and written through Aelios' MCP, and a long page comes back whole", async () => {
    let before = (await sent()).length;
    await post("看小本本");
    // A long page goes out in several bubbles: wait for its end, so the later ones are not taken for the next answers.
    let out = (await waitForSends(before, 1)).join("\n");
    for (const start = Date.now(); !out.includes("下一步：第 29 章") && Date.now() - start < 20000; await sleep(200)) {
      out = (await sent()).slice(before).join("\n");
    }
    assert.ok(out.includes("下一步：第 29 章"), `the end of a long page: ${out.slice(-80)}`);
    let call = (await log()).filter((e) => e.kind === "aelios.mcp").at(-1);
    assert.equal(call.body.params.name, "notebook");
    assert.deepEqual(call.body.params.arguments, { action: "read", name: "经济师进度", namespace: "test-space" });
    before = (await sent()).length;
    await post("记进小本本");
    await waitForSends(before, 1);
    call = (await log()).filter((e) => e.kind === "aelios.mcp").at(-1);
    assert.deepEqual(call.body.params.arguments, { action: "append", name: "经济师进度", content: "第 29 章学完", namespace: "test-space" });
  });

  // Reading real pages (redirects, the browser, compression, the cache) is covered by test/web.mjs.
  await step("web_fetch refuses local addresses", async () => {
    const before = (await sent()).length;
    await post("帮我读本机");
    const [refused] = await waitForSends(before, 1);
    assert.match(refused, /^我查到了：Cannot read this URL/);
  });

  await step("three quick messages are answered once, together", async () => {
    const before = (await sent()).length;
    await post("一");
    await post("二");
    await post("三");
    const out = await waitForSends(before, 2);
    await sleep(3000);
    const all = (await sent()).slice(before);
    assert.equal(all.length, 2, JSON.stringify(all));
    assert.match(out[0], /^收到：\[[^\]]+\] 一\n二\n三$/);
  });

  await step("/status answers without a model turn", async () => {
    const before = (await sent()).length;
    await post("/status");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /^模型：fake\n/);
    assert.match(out, /\n对话：\d+ 条/);
    assert.match(out, /交接信数量：0 封/);
    assert.match(out, /人设：未设置/);
    assert.match(out, /\n最近一次调用：输入 \d+ token，其中缓存读 \d+/);
    assert.match(out, /定时联系：关/);
  });

  await step("/letter before any letter", async () => {
    const before = (await sent()).length;
    await post("/letter");
    assert.deepEqual(await waitForSends(before, 1), ["尚未写过交接信。"]);
  });

  await step("/handoff writes a letter below the automatic threshold, and the conversation carries it", async () => {
    await fillChat();
    let before = (await sent()).length;
    await post("/handoff");
    const [out] = await waitForSends(before, 1, 30000);
    assert.match(out, /^较早的聊天已整理成交接信：\n\n亲爱的下一个我/);
    assert.ok(out.includes("（前文和上一轮一字不差）"), `the letter turn must repeat the chat's request, to be read from cache: ${out}`);
    assert.ok(out.includes("（缓存标记在上一轮那句）"), `the letter turn reads the cache and writes none: the marker stays where the turn before put it: ${out}`);
    before = (await sent()).length;
    await post("交接信在吗");
    assert.deepEqual(await waitForSends(before, 1), ["交接信在。"]);
    const letterIngest = (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:letter");
    assert.equal(letterIngest.length, 1);
    assert.match(letterIngest[0].body.messages[0].content, /^（交接信）亲爱的下一个我/);
  });

  await step("/letter shows the latest letter", async () => {
    const before = (await sent()).length;
    await post("/letter");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /的交接信：\n\n亲爱的下一个我/);
  });

  await step("the web door is shut without WEB_KEY", async () => {
    assert.equal((await fetch(`${WORKER}/web/messages`)).status, 401);
    assert.equal((await web("/web/messages", "wrong")).status, 401);
    assert.equal((await web("/web/check", "test-web-key")).status, 200);
  });

  await step("the web door sees the Telegram conversation, letter included", async () => {
    const response = await web("/web/messages", "test-web-key");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.ok(data.some((l) => l.kind === "letter" && l.text.includes("亲爱的下一个我")), JSON.stringify(data));
    const asked = data.find((l) => l.role === "user" && l.text === "交接信在吗");
    assert.ok(asked, JSON.stringify(data));
    assert.equal(asked.via, "telegram");
    assert.equal(typeof asked.at, "number");
    assert.ok(data.some((l) => l.role === "assistant" && l.text === "交接信在。" && l.via === "telegram"));
  });

  await step("the search finds what she said before the letter, folded out of the chat", async () => {
    const { data } = await (await web("/web/messages", "test-web-key")).json();
    assert.ok(!data.some((l) => l.role === "user" && l.text === "帮我查记忆"), "folded into the letter");
    const response = await web(`/web/search?q=${encodeURIComponent("帮我查记忆")}`, "test-web-key");
    assert.equal(response.status, 200);
    const { results } = await response.json();
    const hit = results.find((h) => h.role === "user");
    assert.ok(hit, JSON.stringify(results));
    assert.equal(hit.before + hit.match + hit.after, "帮我查记忆", "her words, without the time stamp");
    const around = await (await web(`/web/search/around?id=${encodeURIComponent(hit.id)}`, "test-web-key")).json();
    assert.equal(around.lines.find((line) => line.hit)?.id, hit.id, JSON.stringify(around));
    assert.ok(!around.lines.some((line) => /亲爱的下一个我/.test(line.text)), "the letter is not one of the messages");
  });

  await step("the boot packet is fetched again only in a new cache window: after a letter, not while the cache is warm", async () => {
    const fetched = async () => (await log()).filter((e) => e.kind === "aelios.boot").length;
    const carried = async () => {
      const before = (await sent()).length;
      await post("开机包");
      const [out] = await waitForSends(before, 1);
      return Number(out.match(/第 (\d+) 次取/)?.[1]);
    };
    const first = await carried();
    const count = await fetched();
    assert.equal(await carried(), first, "a warm cache keeps the packet it has");
    assert.equal(await fetched(), count, "and Aelios is not asked again");
    await fillChat();
    const before = (await sent()).length;
    await post("/handoff");
    const [letter] = await waitForSends(before, 1, 30000);
    assert.match(letter, /^较早的聊天已整理成交接信/);
    const fresh = await carried();
    assert.ok(fresh > first, `the letter folded the chat, so the next turn takes a fresh packet: ${first} then ${fresh}`);
    assert.equal(await carried(), fresh);
  });

  await step("a message typed on the web is answered there, not on Telegram", async () => {
    const before = (await sent()).length;
    const response = await web("/web/say", "test-web-key", { text: "网页上说一句" });
    assert.deepEqual(await response.json(), { status: "completed" });
    const { data } = await (await web("/web/messages", "test-web-key")).json();
    const said = data.findLast((l) => l.role === "user");
    assert.equal(said.text, "网页上说一句");
    assert.equal(said.via, "web");
    assert.equal(typeof said.at, "number");
    const reply = data.at(-1);
    assert.equal(typeof reply.at, "number");
    assert.match(reply.text, /^收到：\[[^\]]+\] 网页上说一句/);
    await sleep(1500);
    assert.equal((await sent()).length, before);
  });

  await step("a photo she sends reaches the model as a picture, and the web page shows it", async () => {
    const before = (await sent()).length;
    await post("看图", { photo: "photo-1" });
    assert.deepEqual(await waitForSends(before, 1), ["看到 1 张图。"]);
    assert.ok((await log()).some((e) => e.kind === "tg.file" && e.path === "photos/photo-1.jpg"), "the largest size was downloaded");
    const { data } = await (await web("/web/messages", "test-web-key")).json();
    const line = data.findLast((l) => l.role === "user");
    assert.deepEqual([line.text, line.pictures], ["看图", 1], "the words, and one picture to show");
    const picture = await web(`/web/picture?id=${encodeURIComponent(line.id)}&n=0`, "test-web-key");
    assert.equal(picture.status, 200);
    assert.match(picture.headers.get("content-type"), /^image\//);
    assert.equal(picture.headers.get("content-security-policy"), "sandbox", "never a page of this origin");
    assert.equal(picture.headers.get("x-content-type-options"), "nosniff");
    assert.ok((await picture.arrayBuffer()).byteLength > 0);
    assert.equal((await web(`/web/picture?id=${encodeURIComponent(line.id)}&n=1`, "test-web-key")).status, 404, "only the pictures it has");
    assert.equal((await web(`/web/picture?id=${encodeURIComponent(line.id)}&n=0`, "wrong-key")).status, 401, "only with the web key");
  });

  await step("a summed-up photo: the summary never reaches her, and later turns carry it instead of the photo", async () => {
    const before = (await sent()).length;
    await post("摘要这张", { photo: "photo-1" });
    assert.deepEqual(await waitForSends(before, 1), ["收到 1 张，记下了。"], "only the words, never the block");
    await sleep(500);
    const { data } = await (await web("/web/messages", "test-web-key")).json();
    const [asked, answered] = data.slice(-2);
    assert.deepEqual([asked.text, asked.pictures, answered.text], ["摘要这张", 1, "收到 1 张，记下了。"], "the web page shows the picture, not the block");
    const picture = await web(`/web/picture?id=${encodeURIComponent(asked.id)}&n=0`, "test-web-key");
    assert.equal(picture.status, 200, "still openable by its key");
    assert.match(picture.headers.get("content-type"), /^image\//);
    const after = (await sent()).length;
    await post("图还在吗");
    assert.deepEqual(await waitForSends(after, 1), ["换成摘要的 1 张，那条里还有图 0 张，换掉的前一条有缓存标记。"], "the next request is marked before the swapped message");
    const again = (await sent()).length;
    await post("图还在吗");
    assert.deepEqual(await waitForSends(again, 1), ["换成摘要的 1 张，那条里还有图 0 张。"], "only that one request");
  });

  await step("an unavailable photo leaves an explicit failure rather than a bare attachment list", async () => {
    const before = (await sent()).length;
    await post("看图", { photo: "gone" });
    assert.deepEqual(await waitForSends(before, 1), ["看到 0 张图。"]);
  });

  await step("a picture the provider refuses is taken out of the chat and she is told, so the next turn works", async () => {
    const before = (await sent()).length;
    // The fake model answers 403 permission_error for as long as a picture sent with 拒收 is in the chat.
    await post("拒收这张", { photo: "photo-2" });
    const [notice] = await waitForSends(before, 1);
    assert.match(notice, /未能处理图片（403 permission_error）/);
    const { data } = await (await web("/web/messages", "test-web-key")).json();
    assert.equal(data.findLast((l) => l.role === "user").text, "拒收这张\n[图片被退回]");
    const after = (await sent()).length;
    await post("看图");
    assert.deepEqual(await waitForSends(after, 1), ["看到 0 张图。"], "the refused picture no longer goes with every turn");
  });

  await step("the heart keeps a line in Aelios' precious memories", async () => {
    const response = await web("/web/pin", "test-web-key", { text: "这是第二个气泡。" });
    assert.deepEqual(await response.json(), { ok: true });
    const precious = (await log()).filter((e) => e.kind === "aelios.precious").at(-1);
    assert.equal(precious.body.content, "这是第二个气泡。");
    assert.equal(precious.body.namespace, "test-space");
  });

  await step("every turn asks for prompt caching (Claude's Messages API reads it)", async () => {
    const before = (await sent()).length;
    await post("缓存在吗");
    assert.deepEqual(await waitForSends(before, 1), ["缓存标记在，1h。"]);
  });

  await step("the model is picked on the web, after one trial call, and remembered as recent", async () => {
    let model = await (await web("/web/model", "test-web-key")).json();
    assert.equal(model.model, "");
    assert.equal(model.fallback, "fake");
    assert.deepEqual(model.recent, []);
    assert.equal(typeof model.lastUsage.input, "number");
    assert.equal((await web("/web/model", "wrong", { text: "fake" })).status, 401);
    // Aelios turns down a name without its provider, so the trial call fails and nothing is saved.
    let response = await web("/web/model", "test-web-key", { text: "gpt" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /^模型测试失败：.*provider prefix/);
    model = await (await web("/web/model", "test-web-key")).json();
    assert.equal(model.model, "");
    response = await web("/web/model", "test-web-key", { text: " fake " });
    assert.equal(response.status, 200);
    model = await response.json();
    assert.equal(model.model, "fake");
    assert.equal(typeof model.at, "number");
    // Only models that passed their trial call are offered again in the picker.
    assert.deepEqual(model.recent, ["fake"]);
    const before = (await sent()).length;
    await post("/status");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /^模型：fake\n/);
  });

  await step("the picker's list is Aelios' own model list; Aelios refusing is reported, not thrown", async () => {
    await fetch(`${MOCK}/__reset`);
    assert.equal((await web("/web/models", "wrong")).status, 401);
    let list = await (await web("/web/models", "test-web-key")).json();
    assert.deepEqual([list.aelios, list.curated, list.manage, list.error], [true, true, false, undefined]);
    assert.deepEqual(await (await web("/web/models/search?q=gpt", "test-web-key")).json(), { models: [] }, "the catalog is for the main key");
    assert.ok(!(await log()).some((e) => e.kind === "aelios.gateway"));
    assert.deepEqual(list.models, [
      { id: "chatgpt/gpt-5", owner: "chatgpt", main: true },
      { id: "openrouter/openai/gpt-6.1-sol:floor", owner: "openrouter", main: false },
      { id: "anthropic/claude-opus-5-5", owner: "anthropic", main: true }
    ]);
    const asked = (await log()).filter((e) => e.kind === "aelios.models");
    assert.equal(asked.length, 1);
    assert.equal(asked[0].auth, "Bearer test-key");
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ models: "refuse" }), headers: { "content-type": "application/json" } });
    list = await (await web("/web/models", "test-web-key")).json();
    assert.deepEqual([list.aelios, list.models.length, list.curated, list.error], [true, 0, false, "Aelios answered 401"]);
    await fetch(`${MOCK}/__reset`);
  });

  await step("with Aelios connected, the chat goes out through Aelios, which recalls and records it", async () => {
    await fillChat();
    await fetch(`${MOCK}/__reset`);
    let response = await web("/web/model", "test-web-key", { text: "anthropic/claude-test" });
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    let calls = (await log()).filter((e) => e.kind === "aelios.messages");
    assert.equal(calls.length, 1, "the trial call");
    assert.equal(calls[0].purpose, "auxiliary", "the trial call is not something she said");
    assert.equal(calls[0].apiKey, "test-key");
    assert.equal(calls[0].identity, null);
    let before = (await sent()).length;
    await post("从 Aelios 过吗");
    const [first] = await waitForSends(before, 1);
    assert.match(first, /^Aelios 收到 \d+ 条，缓存标记有，旧思考块 0 个$/);
    calls = (await log()).filter((e) => e.kind === "aelios.messages");
    const turn = calls.at(-1);
    assert.equal(turn.purpose, null, "her turn is hers");
    assert.equal(turn.body.model, "anthropic/claude-test");
    assert.equal(turn.body.stream, true);
    assert.ok(turn.body.cache_control, "the cache marker rides along, for Aelios to put on her message");
    assert.match(JSON.stringify(turn.body.messages.at(-1)), /从 Aelios 过吗/);
    // The resident no longer searches or records her turns itself: Aelios does both.
    const own = (await log()).filter((e) => e.kind === "aelios.recall" || (e.kind === "aelios.ingest" && e.body.source === "aelios-resident"));
    assert.deepEqual(own, []);
    before = (await sent()).length;
    await post("再来一句");
    const [second] = await waitForSends(before, 1);
    assert.match(second, /^Aelios 收到 \d+ 条，缓存标记有，旧思考块 0 个$/, "earlier thinking stays home");
    const next = (await log()).filter((e) => e.kind === "aelios.messages").at(-1);
    assert.equal(next.purpose, null);
    assert.match(JSON.stringify(next.body.messages.at(-1)), /再来一句/);
    assert.deepEqual(next.body.system, turn.body.system, "the new turn keeps the same system prefix");
    const system = JSON.stringify(turn.body.system);
    assert.match(system, /A message that begins with \\"\(Not from them\\" is a note from the system/, "the chat rules are there");
    assert.doesNotMatch(system, /Think agent|Capabilities available in this turn|file tools/, "Think's block for a working agent is not");
    assert.deepEqual(next.body.tools, turn.body.tools, "the new turn keeps the same tools");
    assert.deepEqual(next.body.messages.slice(0, turn.body.messages.length), turn.body.messages, "the new turn keeps the earlier Claude messages");
  });

  await step("the letter written through Aelios is marked as not hers", async () => {
    const before = (await sent()).length;
    await post("/handoff");
    const [out] = await waitForSends(before, 1, 30000);
    assert.match(out, /^较早的聊天已整理成交接信/);
    const letter = (await log()).filter((e) => e.kind === "aelios.messages").at(-1);
    assert.equal(letter.purpose, "auxiliary");
    assert.match(JSON.stringify(letter.body.messages.at(-1)), /time to write a handoff letter/);
    // Nothing reads what the letter's turn would write, so the marker is on her last message, as on her turn.
    assert.equal(letter.body.cache_control, undefined, "no marker at the end");
    const marked = letter.body.messages.flatMap((m, i) => (Array.isArray(m.content) ? m.content : []).map((b, j) => (b.cache_control ? [i, j, b] : null)).filter(Boolean));
    const her = letter.body.messages.length - 3;
    assert.equal(marked.length, 1, JSON.stringify(marked));
    assert.equal(marked[0][0], her);
    assert.equal(marked[0][1], letter.body.messages[her].content.length - 1, "on its last block");
    assert.match(JSON.stringify(letter.body.messages[her]), /再来一句/);
    assert.deepEqual(marked[0][2].cache_control, { type: "ephemeral", ttl: "1h" });
  });

  await step("a model Aelios keeps no memory for is not picked; a Workers AI id goes under workers-ai/", async () => {
    let response = await web("/web/model", "test-web-key", { text: "anthropic/plain-model" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /不在 Aelios 身份的主模型列表中/);
    assert.ok(!(await log()).some((e) => e.kind === "aelios.gateway"), "with another key nothing is written there");
    response = await web("/web/model", "test-web-key", { text: "@cf/test/glm" });
    assert.equal(response.status, 200);
    const before = (await sent()).length;
    await post("换成聊天格式");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /^Aelios（workers-ai\/@cf\/test\/glm）收到：\[[^\]]+\] 换成聊天格式$/);
    const turn = (await log()).filter((e) => e.kind === "aelios.chat").at(-1);
    assert.equal(turn.auth, "Bearer test-key");
    assert.equal(turn.purpose, null);
    assert.equal((await (await web("/web/model", "test-web-key")).json()).memoryOff, false);
  });

  await step("when Aelios keeps no memory for her turns any more, the page and /status say so", async () => {
    let response = await web("/web/model", "test-web-key", { text: "anthropic/claude-dropped" });
    assert.equal(response.status, 200);
    let before = (await sent()).length;
    await post("还记得住吗");
    await waitForSends(before, 1);
    const now = await (await web("/web/model", "test-web-key")).json();
    assert.deepEqual([now.memoryOff, now.manage], [true, false]);
    before = (await sent()).length;
    await post("/status");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /长期记忆 Aelios：已连接，但当前模型不在此身份的主模型列表中/);
    response = await web("/web/model", "test-web-key", { text: "@cf/test/glm" });
    assert.equal((await response.json()).memoryOff, false, "only for the model it was said about");
  });

  await step("Claude's thinking is asked to be shown, and THINKING_EFFORT set on the settings page applies", async () => {
    const lastMessages = async () => (await log()).filter((e) => e.kind === "aelios.messages").at(-1);
    let response = await web("/web/model", "test-web-key", { text: "anthropic/claude-opus-5.5" });
    assert.equal(response.status, 200);
    let call = await lastMessages();
    assert.equal(call.purpose, "auxiliary");
    assert.deepEqual(call.body.thinking, { type: "adaptive", display: "summarized" }, "the trial call is shaped like the chat");
    assert.equal(call.body.output_config, undefined, "auto sends no effort");
    response = await web("/web/config", "test-web-key", { key: "THINKING_EFFORT", text: "huge" });
    assert.equal(response.status, 400);
    await web("/web/config", "test-web-key", { key: "THINKING_EFFORT", text: "high" });
    let before = (await sent()).length;
    await post("想深一点");
    await waitForSends(before, 1);
    call = await lastMessages();
    assert.equal(call.purpose, null);
    assert.equal(call.body.model, "anthropic/claude-opus-5.5", "as it was picked: how a provider spells it is Aelios' business");
    assert.deepEqual(call.body.thinking, { type: "adaptive", display: "summarized" });
    assert.deepEqual(call.body.output_config, { effort: "high" });
    await web("/web/config", "test-web-key", { key: "THINKING_EFFORT", text: "" });
    before = (await sent()).length;
    await post("回到默认");
    await waitForSends(before, 1);
    assert.equal((await lastMessages()).body.output_config, undefined);
    response = await web("/web/model", "test-web-key", { text: "@cf/test/glm" });
    assert.equal(response.status, 200);
  });

  await step("settings apply reasoning effort on GPT and Gemini chat requests", async () => {
    const config = (key, text) => web("/web/config", "test-web-key", { key, text });
    const choose = (text) => web("/web/model", "test-web-key", { text });
    const lastChat = async () => (await log()).findLast((entry) => entry.kind === "aelios.chat");
    try {
      for (const [model, first, top] of [["openai/gpt-5", "minimal", "high"],
        ["chatgpt/gpt-6.2-sol", "low", "max"], ["google-ai-studio/gemini-4-hydrogen", "low", "xhigh"]]) {
        assert.equal((await config("THINKING_EFFORT", "minimal")).status, 200);
        assert.equal((await choose(model)).status, 200);
        const trial = await lastChat();
        assert.deepEqual([trial.body.model, trial.body.reasoning_effort, trial.purpose], [model, first, "auxiliary"]);
        assert.equal((await config("THINKING_EFFORT", "max")).status, 200);
        const before = (await sent()).length;
        await post("请认真想想");
        await waitForSends(before, 1);
        const chat = await lastChat();
        assert.deepEqual([chat.body.model, chat.body.reasoning_effort, chat.purpose], [model, top, null]);
      }
      // One nobody listed is asked too. It minds: found out as it is picked, said on the page, and her message goes without.
      assert.equal((await choose("custom-stiff/some-new-one")).status, 200);
      const page = await (await web("/web/config", "test-web-key")).json();
      assert.deepEqual([page.efforts, page.effortRefused], [["low", "medium", "high", "max"], true]);
      const mark = (await log()).length;
      const before = (await sent()).length;
      await post("新来的也认真想想");
      await waitForSends(before, 1);
      const asked = (await log()).slice(mark).filter((entry) => entry.kind === "aelios.chat");
      assert.deepEqual(asked.map((entry) => entry.body.reasoning_effort), [undefined]);
    } finally {
      await config("THINKING_EFFORT", "");
      await choose("@cf/test/glm");
    }
  });

  await step("OpenAI's GPT goes on the Responses API, in pro mode with GPT_PRO and on flex with GPT_FLEX", async () => {
    const config = (key, text) => web("/web/config", "test-web-key", { key, text });
    const last = async () => (await log()).findLast((entry) => /^aelios\.(?:chat|responses|messages)$/.test(entry.kind));
    const say = async (text) => {
      const before = (await sent()).length;
      await post(text);
      const [reply] = await waitForSends(before, 1);
      return { reply, call: await last() };
    };
    try {
      assert.equal((await config("GPT_PRO", "maybe")).status, 400);
      assert.equal((await config("GPT_PRO", "on")).status, 200);
      assert.equal((await config("GPT_FLEX", "on")).status, 200);
      await config("THINKING_EFFORT", "high");
      assert.equal((await web("/web/model", "test-web-key", { text: "openai/gpt-5.6-sol" })).status, 200);
      const trial = await last();
      assert.deepEqual([trial.kind, trial.purpose, trial.body.reasoning, trial.body.service_tier], ["aelios.responses", "auxiliary", { effort: "high" }, undefined], "a model is tried the quick way");
      let { reply, call } = await say("反复想想再答");
      assert.match(reply, /想了几遍/);
      assert.deepEqual([call.kind, call.purpose, call.body.reasoning.mode, call.body.service_tier, call.body.store], ["aelios.responses", null, "pro", "flex", false]);
      assert.ok(call.body.input.at(-1).content.some((part) => part.text.includes("反复想想再答")));
      ({ call } = await say("再想一次"));
      assert.ok(JSON.stringify(call.body.input).includes("想了几遍"), "its last reply goes back");
      assert.ok(!/SEALED-THINKING|掂量了几遍|item_reference/.test(JSON.stringify(call.body.input)), "without the thinking behind it");
      const { rows } = await (await web("/web/usage", "test-web-key")).json();
      const row = rows.find((entry) => entry.model === "openai/gpt-5.6-sol" && entry.kind === "chat");
      assert.deepEqual([row.run, row.input, row.cacheRead, row.output, row.reasoning], ["pro flex", 100_000, 200_000, 1000, 600]);
      // Half of 100k × $5 + 200k × $0.50 + 1k × $30 per million: pro's total says nothing about a long prompt.
      assert.ok(Math.abs(row.cost - 0.315) < 1e-9, String(row.cost));
      await config("GPT_PRO", "off");
      ({ call } = await say("只走半价"));
      assert.deepEqual([call.kind, call.body.service_tier, call.body.reasoning], ["aelios.responses", "flex", { effort: "high" }]);
      await config("GPT_FLEX", "");
      ({ call } = await say("都关了"));
      assert.deepEqual([call.kind, call.body.service_tier, call.body.store], ["aelios.responses", undefined, false]);
      // The same GPT through a relay: by its name, and only when the relay has that API.
      const takes = async () => (await (await web("/web/config", "test-web-key")).json()).gpt;
      const since = async (work) => { const before = (await log()).length; await work(); return (await log()).slice(before).filter((entry) => /^aelios\.(?:chat|responses)$/.test(entry.kind)).map((entry) => [entry.kind, entry.purpose]); };
      await config("GPT_PRO", "on");
      await web("/web/model", "test-web-key", { text: "openrouter/openai/gpt-5.6-sol" });
      assert.deepEqual(await takes(), { model: "openrouter/openai/gpt-5.6-sol", aside: true, pro: true, flex: true, refused: false });
      assert.deepEqual(await since(async () => { ({ reply, call } = await say("走中转想一想")); }), [["aelios.responses", "auxiliary"], ["aelios.responses", null]]);
      assert.match(reply, /想了几遍/);
      assert.deepEqual([call.body.model, call.body.reasoning.mode], ["openrouter/openai/gpt-5.6-sol", "pro"]);
      assert.deepEqual(await since(() => say("再走一次")), [["aelios.responses", null]], "asked once");
      await web("/web/model", "test-web-key", { text: "custom-old/gpt-5.6-sol" });
      assert.deepEqual(await since(async () => { ({ reply, call } = await say("老中转也要回")); }), [["aelios.responses", "auxiliary"], ["aelios.chat", null]], "what she said goes out once");
      assert.match(reply, /老中转也要回/);
      assert.equal(call.body.reasoning_effort, "high");
      assert.deepEqual(await takes(), { model: "custom-old/gpt-5.6-sol", aside: true, pro: true, flex: true, refused: true });
    } finally {
      for (const key of ["GPT_PRO", "GPT_FLEX", "THINKING_EFFORT"]) await config(key, "");
      await web("/web/model", "test-web-key", { text: "@cf/test/glm" });
    }
  });

  await step("the usage timeline has a row for every call, with the cache split and a list price, and no chat", async () => {
    assert.equal((await web("/web/usage", "wrong")).status, 401);
    const usage = await (await web("/web/usage", "test-web-key")).json();
    assert.equal(usage.keepDays, 90);
    const { today, week, month } = usage.totals;
    assert.ok(today.calls > 0 && today.calls === week.calls && week.calls === month.calls, JSON.stringify(usage.totals));
    if (!usage.more) assert.equal(today.calls, usage.rows.length);
    assert.ok(usage.rows.every((row, i) => i === 0 || row.id < usage.rows[i - 1].id), "newest first");
    const test = usage.rows.filter((row) => row.model === "anthropic/claude-test");
    assert.deepEqual([...new Set(test.map((row) => row.kind))].sort(), ["chat", "letter", "trial"]);
    const chats = test.filter((row) => row.kind === "chat");
    assert.equal(chats.length, 2);
    for (const row of chats) {
      assert.equal(row.via, "telegram");
      assert.deepEqual([row.input, row.cacheRead, row.cacheWrite, row.cacheWrite1h, row.output], [20, 1000, 300, 300, 5]);
      assert.equal(row.cost, null, "a model with no list price");
    }
    const opus = usage.rows.filter((row) => row.model === "anthropic/claude-opus-5.5" && row.kind === "chat");
    assert.equal(opus.length, 2);
    // 20 × $4 + 1000 × $0.20 + 300 × $8 (one-hour write) + 5 × $20, per million tokens.
    for (const row of opus) assert.ok(Math.abs(row.cost - 0.00278) < 1e-9, String(row.cost));
    assert.ok(today.unpriced > 0 && today.cost >= 0.00556 - 1e-9, JSON.stringify(today));
    assert.ok(usage.rows.some((row) => row.model === "fake" && row.tools.includes("memory_recall")), "tool names are kept");
    const text = JSON.stringify(usage);
    for (const said of ["从 Aelios 过吗", "再来一句", "想深一点"]) assert.ok(!text.includes(said), `no chat in the timeline: ${said}`);
    const older = await (await web(`/web/usage?before=${usage.rows[1].id}`, "test-web-key")).json();
    assert.equal(older.totals, null, "the totals come with the first page only");
    assert.ok(older.rows.length > 0 && older.rows.every((row) => row.id < usage.rows[1].id));
  });

  await step("the settings page: secrets stay unread, bad values are refused, a saved value applies to the next message", async () => {
    assert.equal((await web("/web/config", "wrong")).status, 401);
    let config = await (await web("/web/config", "test-web-key")).json();
    const field = (key) => config.fields.find((f) => f.key === key);
    assert.deepEqual(field("AELIOS_API_KEY"), { key: "AELIOS_API_KEY", kind: "secret", value: "", fromWorker: "", saved: false, workerHas: true });
    assert.ok(!JSON.stringify(config).includes("test-key"), "no secret reaches the page");
    assert.equal(field("TIME_ZONE").fromWorker, "Asia/Shanghai");
    assert.equal(field("KEEP_RECENT_TOKENS"), undefined, "the old retention setting is no longer editable");
    config = await (await web("/web/config", "test-web-key", { key: "LETTER_TOKEN_THRESHOLD", text: "50000" })).json();
    assert.equal(field("LETTER_TOKEN_THRESHOLD").value, "50000");
    config = await (await web("/web/config", "test-web-key", { key: "LETTER_TOKEN_THRESHOLD", text: "" })).json();
    assert.equal(field("LETTER_TOKEN_THRESHOLD").value, "");
    assert.ok(!config.fields.some((f) => ["TG_WEBHOOK_SECRET", "WEB_KEY"].includes(f.key)), "the webhook secret and the web key are never on the page");
    assert.deepEqual(field("TG_BOT_TOKEN"), { key: "TG_BOT_TOKEN", kind: "secret", value: "", fromWorker: "", saved: false, workerHas: true });
    assert.ok(!JSON.stringify(config).includes("test-token") && !JSON.stringify(config).includes(SECRET));
    for (const [key, text, problem] of [
      ["TIME_ZONE", "Mars/Olympus", /时区/],
      ["LETTER_TOKEN_THRESHOLD", "abc", /大于 8000 的整数/],
      ["LETTER_TOKEN_THRESHOLD", "Infinity", /大于 8000 的整数/],
      ["LETTER_TOKEN_THRESHOLD", "1e309", /大于 8000 的整数/],
      ["LETTER_TOKEN_THRESHOLD", "8000", /大于 8000 的整数/],
      ["LETTER_TOKEN_THRESHOLD", "9000.5", /大于 8000 的整数/],
      ["KEEP_RECENT_TOKENS", "10", /设置不存在/],
      ["LETTER_IDLE_MINUTES", "Infinity", /分钟数/],
      ["CACHE_TTL", "2h", /可选值/],
      ["AELIOS_URL", "ftp://x", /https/],
      ["NOT_A_SETTING", "x", /设置不存在/],
      ["CHECKIN_SCHEDULE", "whenever you like", /请检查时间格式/]
    ]) {
      const response = await web("/web/config", "test-web-key", { key, text });
      assert.equal(response.status, 400, key);
      assert.match((await response.json()).error, problem, key);
    }
    config = await (await web("/web/config", "test-web-key")).json();
    assert.equal(field("CHECKIN_SCHEDULE").value, "", "a schedule that cannot be armed is not kept");
    // The identity in Aelios: the next message goes out as it.
    config = await (await web("/web/config", "test-web-key", { key: "AELIOS_IDENTITY", text: " resident " })).json();
    assert.equal(field("AELIOS_IDENTITY").value, "resident");
    let before = (await sent()).length;
    await post("换身份");
    await waitForSends(before, 1);
    assert.equal((await log()).filter((e) => e.kind === "aelios.chat").at(-1).identity, "resident");
    // Who may talk on Telegram: someone else, then back to the Worker's own list.
    config = await (await web("/web/config", "test-web-key", { key: "TG_ALLOWED", text: "@someone_else" })).json();
    before = (await sent()).length;
    await post("现在不认我了");
    await sleep(2500);
    assert.equal((await sent()).length, before, "her chat is not in the list any more");
    config = await (await web("/web/config", "test-web-key", { key: "TG_ALLOWED", text: "" })).json();
    assert.equal(field("TG_ALLOWED").value, "");
    before = (await sent()).length;
    await post("又认我了");
    await waitForSends(before, 1);
    // A secret saved here wins over the Worker's, and is still never shown.
    config = await (await web("/web/config", "test-web-key", { key: "AELIOS_API_KEY", text: "panel-key" })).json();
    assert.equal(field("AELIOS_API_KEY").saved, true);
    assert.ok(!JSON.stringify(config).includes("panel-key"));
    before = (await sent()).length;
    await post("换钥匙");
    await waitForSends(before, 1);
    assert.equal((await log()).filter((e) => e.kind === "aelios.chat").at(-1).auth, "Bearer panel-key");
    for (const key of ["AELIOS_API_KEY", "AELIOS_IDENTITY"]) await web("/web/config", "test-web-key", { key, text: "" });
    const response = await web("/web/model", "test-web-key", { text: "fake" });
    assert.equal(response.status, 200);
  });

  let fallback;
  await step("with no persona written yet, the default line is the persona", async () => {
    const persona = await (await web("/web/persona", "test-web-key")).json();
    assert.equal(persona.text, "");
    assert.equal(persona.at, null);
    assert.deepEqual(persona.versions, []);
    fallback = persona.fallback;
    assert.ok(fallback);
    const before = (await sent()).length;
    await post("你是谁");
    assert.deepEqual(await waitForSends(before, 1), [fallback]);
  });

  await step("a persona saved on the web applies from the next message", async () => {
    assert.equal((await web("/web/persona", "wrong", { text: "x" })).status, 401);
    assert.equal((await web("/web/persona", "test-web-key", { text: "长".repeat(30001) })).status, 400);
    const response = await web("/web/persona", "test-web-key", { text: "  你是测试用的住户，说话很温柔。\n第二行。  " });
    const saved = await response.json();
    assert.equal(response.status, 200);
    assert.equal(saved.text, "你是测试用的住户，说话很温柔。\n第二行。");
    assert.equal(typeof saved.at, "number");
    const before = (await sent()).length;
    await post("你是谁");
    assert.deepEqual(await waitForSends(before, 1), ["你是测试用的住户，说话很温柔。"]);
    const [status] = await (async () => {
      const mark = (await sent()).length;
      await post("/status");
      return waitForSends(mark, 1);
    })();
    assert.match(status, /人设：已自定义，20 字/);
  });

  await step("earlier personas can be brought back, and saving empty goes back to the default", async () => {
    await web("/web/persona", "test-web-key", { text: "第二版人设。" });
    const persona = await (await web("/web/persona", "test-web-key", { text: "" })).json();
    assert.equal(persona.text, "");
    assert.deepEqual(persona.versions.map((v) => v.text), ["第二版人设。", "你是测试用的住户，说话很温柔。\n第二行。"]);
    const before = (await sent()).length;
    await post("你是谁");
    assert.deepEqual(await waitForSends(before, 1), [fallback]);
  });

  await step("with PERSONA_EDIT on it changes its own persona, which the web page shows with the one before", async () => {
    const say = async (text) => {
      const before = (await sent()).length;
      await post(text);
      return (await waitForSends(before, 1)).join("\n");
    };
    const persona = async () => (await web("/web/persona", "test-web-key")).json();
    let config = await (await web("/web/config", "test-web-key")).json();
    assert.equal(config.fields.find((f) => f.key === "PERSONA_EDIT").value, "", "off unless turned on");
    assert.match(await say("改人设工具在吗"), /没有 edit_persona/);
    config = await (await web("/web/config", "test-web-key", { key: "PERSONA_EDIT", text: "on" })).json();
    assert.equal(config.fields.find((f) => f.key === "PERSONA_EDIT").value, "on");
    assert.match(await say("改人设工具在吗"), /有 edit_persona/);
    // Added at the end of the default line, then a piece of it replaced: each one an earlier version.
    assert.match(await say("人设加一句：你叫麻薯。"), /"saved":true/);
    assert.equal((await persona()).text, `${fallback}\n\n你叫麻薯。`);
    assert.equal((await persona()).versions[0].text, fallback, "the default line it started from is kept as an earlier version");
    assert.match(await say("人设改成：你叫麻薯。=>你叫团子。"), /"saved":true/);
    const changed = await persona();
    assert.equal(changed.text, `${fallback}\n\n你叫团子。`);
    assert.equal(changed.versions[0].text, `${fallback}\n\n你叫麻薯。`);
    assert.equal(changed.fallback, fallback);
    // What it cannot do: change a piece that is not there, write what some keys refuse, or leave nothing.
    assert.match(await say("人设改成：没有这句=>随便"), /Not changed: old_text is not in your persona/);
    assert.match(await say("人设加一句：我住在 Claude Code 里。"), /Not changed: Some Claude API keys/);
    assert.match(await say(`人设改成：${fallback}\n\n你叫团子。=>`), /Not changed: That would leave your persona empty/);
    assert.equal((await persona()).text, `${fallback}\n\n你叫团子。`, "nothing refused was saved");
    const notices = async () => ((await (await web("/web/messages", "test-web-key")).json()).data.filter((line) => line.kind === "notice" && line.text === "住户修改了人设")).length;
    assert.equal(await notices(), 2, "a line in the chat for each change");
    // Cleared back to the default line, then changed from there: the default line stays recoverable as well.
    await web("/web/persona", "test-web-key", { text: "" });
    assert.match(await say("人设加一句：你叫年糕。"), /"saved":true/);
    const cleared = await persona();
    assert.equal(cleared.text, `${fallback}\n\n你叫年糕。`);
    assert.equal(cleared.versions[0].text, fallback, "the default line is an earlier version after a clear too");
    assert.equal(await notices(), 3, "a line for that change too");
    // Off again: the tool is gone, the persona it wrote stays.
    await web("/web/config", "test-web-key", { key: "PERSONA_EDIT", text: "" });
    assert.match(await say("改人设工具在吗"), /没有 edit_persona/);
    await web("/web/persona", "test-web-key", { text: "" });
  });
}
