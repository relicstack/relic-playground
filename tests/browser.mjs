import {chromium} from "playwright";
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {mkdtemp, readFile, symlink, unlink, rmdir} from "node:fs/promises";
import {resolve} from "node:path";
import {once} from "node:events";

const port = 17431;
// Replicate a GitHub Pages project site. Absolute asset paths must fail.
const origin = "http://127.0.0.1:" + port;
const base = origin + "/relic-playground/";
const site = await mkdtemp(".build/test-site-");
const link = site + "/relic-playground";
await symlink(resolve("dist"), link);
const server = spawn("python3", ["-u","-m","http.server",port,"--bind","127.0.0.1","--directory",site],
  {stdio:["ignore","pipe","ignore"]});
let browser;
try {
  await Promise.race([once(server.stdout,"data"), once(server,"exit").then(()=>{throw Error("Server failed to start");})]);
  browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const failures = [];
  page.on("pageerror", e => failures.push(e.stack));
  page.on("console", msg => {if (msg.type()==="error") failures.push(msg.text());});
  page.on("request", r => {
    if (!(r.url().startsWith(base) || r.url().startsWith("blob:" + origin + "/")) || r.method()!=="GET") failures.push(r.url());
  });
  await page.goto(base);
  await page.waitForSelector("#qOut table, #qOut .console", {timeout:10000});
  console.log("First result",await page.locator("#qOut").innerText());
  await page.screenshot({path:".build/playground.png"});
  // Drive the same UI that visitors see, including changes to the query itself.
  assert.equal(await page.locator("#qOut tr").count(),4);
  await page.locator("#qOut tr").nth(2).click();
  assert.match(await page.locator("#srcHl mark").first().textContent(),/emit\(2/);
  await page.click('[data-tab="trace"]');
  await page.locator(".debugLine.available").nth(1).click();
  await page.click("#debugContinue");
  await page.waitForSelector(".flowPanel.active");
  assert.match(await page.locator("#debugPosition").textContent(), /Step 2 of 6 · breakpoint/);
  await page.click("#debugNext");
  assert.match(await page.locator("#debugPosition").textContent(),/Step 3/);
  await page.click('[data-tab="facts"]');
  await page.selectOption("#factRel","calls");
  assert(await page.locator("#factsOut tr").count()>1);
  await page.click('[data-tab="ast"]');
  await page.click("#astExpand");
  assert(await page.locator(".astRow").count()>5);
  await page.click("#graphToggle");
  await page.waitForSelector("#graph");
  await page.click("#graphToggle");
  await page.click('[data-tab="query"]');
  await page.context().setOffline(true);
  await page.fill("#inputs input","retry");
  await page.click("#runBtn");
  await page.waitForSelector("#qOut table");
  assert.match(await page.locator("#qOut").innerText(),/retry/);
  await page.fill("#qEd",'.decl hello(name:symbol)\n.output hello\nhello("Changed").');
  await page.click("#runBtn");
  await page.waitForSelector("#qOut table");
  assert.match(await page.locator("#qOut").innerText(),/Changed/);
  await page.evaluate(() => {
    document.querySelector("#runBtn").click();
    document.querySelector("#stop").click();
  });
  assert.equal(await page.locator("#qOut").innerText(), "Stopped.");
  await page.fill("#qEd",".decl broken(");
  await page.click("#runBtn");
  await page.waitForSelector("#qOut .console");
  assert.match(await page.locator("#qOut").innerText(),/error|syntax/i);
  await page.click("#reset");
  await page.waitForSelector("#qOut table");
  await page.selectOption("#scenario","3");
  await page.waitForSelector("#qOut table");
  await page.locator("#qOut tr").nth(1).click();
  assert.equal(await page.locator('#files [aria-pressed=true]').textContent(),"example.cpp");
  await page.fill("#querySearch","calls_in_loops");
  await page.press("#querySearch","Enter");
  await page.waitForSelector("#qOut table");
  assert.match(await page.locator("#qOut").innerText(),/visit/);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.body.scrollWidth),390);
  await page.setViewportSize({width:1440,height:900});
  await page.context().setOffline(false);
  const data = JSON.parse(await readFile("dist/examples.json"));
  const expected = JSON.parse(await readFile(".build/examples/expected.json"));
  assert.deepEqual(Object.keys(data.examples).sort(),Object.keys(expected).sort());
  let checked = 0;
  for (const [name, cases] of Object.entries(expected)) {
    assert.equal(cases.length,data.examples[name].cases.length);
    for (const [index, test] of cases.entries()) {
      try {
        const results = await page.evaluate(async ({name,index})=>{
          const {evaluate} = await import("./engine.js");
          window.samples ??= await fetch("examples.json").then(r=>r.json());
          const ex = samples.examples[name];
          return evaluate(samples, ex, ex.query, ex.cases[index].input, true);
        }, {name,index});
        assert.equal(Object.keys(results).length,1);
        const {columns, rows, truncated} = Object.values(results)[0];
        assert(!truncated);
        const actual = rows.map(row=>test.columns.map(key=>{
          assert(columns.includes(key), "Missing column "+key);
          return row[columns.indexOf(key)];
        }));
        const sorted = rows => rows.map(row=>JSON.stringify(row.map(String))).sort();
        assert.deepEqual(sorted(actual),sorted(test.rows));
        checked++;
      } catch (e) { failures.push(name+" "+index+" "+e.message.slice(0,500)); }
    }
  }
  console.log(checked,"cases matched native expectations");
  if (failures.length) console.log(failures.slice(0,10));
  assert.equal(failures.length,0);
} finally {
  await browser?.close();
  server.kill();
  await unlink(link);
  await rmdir(site);
}
