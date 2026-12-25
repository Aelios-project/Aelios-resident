import assert from "node:assert/strict";
import { WORKER, MOCK, sent, post, web, waitForSends, step } from "./helpers.mjs";

export async function sites() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const ask = async (text, count = 1) => {
    const before = (await sent()).length;
    await post(text);
    return (await waitForSends(before, count)).join("\n");
  };
  const add = (site, key) => web("/web/sites", KEY, { site, key });

  await step("a site's key is saved on the settings page, shown without its values, and the model is told the site", async () => {
    assert.doesNotMatch(await ask("读网页怎么说"), /key for/);
    const saved = await add("https://Gated.example/a/", "CF-Access-Client-Id: id-1.access\nCF-Access-Client-Secret: secret-1");
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.deepEqual((await saved.json()).sites, [{ host: "gated.example", names: ["CF-Access-Client-Id", "CF-Access-Client-Secret"] }]);
    const listed = await (await web("/web/sites", KEY)).text();
    assert.ok(listed.includes("gated.example") && !listed.includes("secret-1") && !listed.includes("id-1.access"), listed);
    assert.equal((await fetch(`${WORKER}/web/sites`)).status, 401, "not without the web key");
    const told = await ask("读网页怎么说");
    assert.match(told, /They gave you a key for gated\.example, so the private pages there open too\./);
    assert.ok(!told.includes("secret-1"));
  });

  await step("what cannot be a site or a key is refused", async () => {
    for (const [site, key, said] of [
      ["http://plain.example", "t", /仅支持 https/],
      ["localhost", "t", /无法访问/],
      ["127.0.0.1:9999", "t", /无法访问/],
      ["ok.example", "", /请填写密钥/],
      ["ok.example", "Host: other.example", /不能使用请求头 Host/],
      ["ok.example", "a: 1\nwords", /名称: 值/]
    ]) {
      const response = await add(site, key);
      assert.equal(response.status, 400, site);
      assert.match((await response.json()).error, said, `${site} ${key}`);
    }
  });

  await step("/status lists the sites with a key; one is taken off on the settings page", async () => {
    assert.ok(!(await add("raw.githubusercontent.com", "github_pat_test")).error);
    assert.match(await ask("/status"), /网站密钥：gated\.example、raw\.githubusercontent\.com/);
    const removed = await web("/web/sites/remove", KEY, { host: "gated.example" });
    assert.deepEqual((await removed.json()).sites, [{ host: "raw.githubusercontent.com", names: ["Authorization"] }]);
    assert.match(await ask("读网页怎么说"), /key for raw\.githubusercontent\.com,/);
  });
}
