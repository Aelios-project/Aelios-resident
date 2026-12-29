import assert from "node:assert/strict";
import { MOCK, log, sleep, step, web } from "./helpers.mjs";

/** The local Worker has no version of its own to replace, so only Aelios is updated here. */
export async function update() {
  const KEY = "test-web-key";
  const json = async (path, body) => (await web(path, KEY, body)).json();
  const aelios = (aeliosUpdate) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosUpdate }) });
  const posts = async () => (await log()).filter((e) => e.kind === "aelios.update" && e.method === "POST" && e.path === "/api/admin/update").length;
  await fetch(`${MOCK}/__reset`);

  await step("pressed twice, on two devices and on another resident's page: Aelios is told once, and the page follows it", async () => {
    await aelios({ takes: 2000 });
    await json("/web/residents", { id: "mochi", name: "麻薯" });
    const before = await json("/web/update");
    assert.deepEqual([before.aelios.state, before.aelios.current, before.aelios.latest], ["available", "v1.0.0", "v1.1.0"]);
    assert.ok(!JSON.stringify(before).includes("test-key"), "the key stays here");
    const all = await Promise.all(["/web/update/start", "/web/update/start", "/r/mochi/web/update/start"].map((path) => web(path, KEY, {})));
    assert.deepEqual(all.map((r) => r.status).sort(), [200, 400, 400]);
    // The page opened again half way sees where it is.
    const half = await json("/r/mochi/web/update?fresh=1");
    assert.deepEqual([half.state, half.step, half.aelios.state], ["running", "Aelios", "running"]);
    let now = half;
    for (let i = 0; i < 40 && now.state === "running"; i += 1) { await sleep(500); now = await json("/web/update"); }
    assert.deepEqual([now.state, now.aelios.state, now.aelios.current], ["done", "current", "v1.1.0"]);
    assert.equal(await posts(), 1);
  });
}
