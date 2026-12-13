import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import AnyListClient from "../src/anylist-client.js";
import { registerAllTools } from "../src/tools/index.js";
import { createMockServer } from "./tools/helpers.js";
import { Transports, LoginStore } from "../src/http/sessions.js";

function fixture() {
  const client = new AnyListClient({ username: "test", password: "test", defaultListName: "A" });
  client.governor = { assertAvailable() {}, assertBatchCapacity() {} };
  const calls = [];
  client.client = {
    getLists: async () => calls.push("read"),
    getListByName: name => ({ name, getItemByName: () => null,
      addItem: async item => calls.push([name, item.name]) }),
    createItem: item => item,
  };
  function transport() {
    const { server, handlers } = createMockServer();
    registerAllTools(server, () => client);
    return handlers;
  }
  return { client, calls, transport };
}

test("parallel shopping calls across transports keep their target list", async () => {
  const { transport, calls } = fixture();
  await Promise.all(["A","B"].map(name => transport().shopping({
    action: "add_item", name, list_name: name,
  })));
  assert.deepEqual(calls, ["read", ["A","A"], "read", ["B","B"]]);
});

test("batch awaits writes, preserves omitted quantities and reports a failed save", async () => {
  const { client, transport } = fixture();
  const existing = { checked: true, quantity: "3 kg", save: async () => {
    await new Promise(resolve => setImmediate(resolve));
    throw new Error("offline");
  }};
  client.client.getListByName = name => ({ name, getItemByName: () => existing });
  const result = await transport().shopping({ action: "add_items", items: ["rice"] });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /offline/);
  assert.equal(existing.quantity, "3 kg");
});

test("each governed command reads once and reuses the current snapshot", async () => {
  const { client, calls, transport } = fixture();
  client.client._getUserData = async refresh => {
    assert.equal(refresh, false);
    return { recipeDataResponse: { recipeCollections: [] } };
  };
  client.client.getRecipes = client.client.getMealPlanningCalendarEvents = async refresh => {
    assert.equal(refresh, false);
    return [];
  };
  const tools = transport();
  for (const name of ["recipe_collections", "recipes", "meal_plan"]) {
    const result = await tools[name]({ action: name === "meal_plan" ? "list_events" : "list" });
    assert.ok(!result.isError, result.content[0].text);
  }
  assert.deepEqual(calls, ["read","read","read"]);
});

test("active streams survive capacity and idle sweeps, closed streams expire", () => {
  const pool = new Transports(1, 0);
  const res = new EventEmitter();
  let closed = 0;
  const entry = { active: 0, server: { close: async () => { closed++; } } };
  pool.set("a", entry);
  pool.track(entry, res);
  assert.equal(pool.reserve(), false);
  pool.sweep();
  assert.equal(closed, 0);
  res.emit("close");
  pool.sweep();
  assert.equal(closed, 1);
  assert.equal(pool.reserve(), true);
  assert.equal(pool.reserve(), false);
});

test("login store bounds entries and expires cookies", () => {
  const store = new LoginStore();
  for (let i = 0; i <= 256; i++) store.set(i, { cookie: { expires: new Date(Date.now() + 60000) } });
  store.get(0, (_, value) => assert.equal(value, null));
  store.get(1, (_, value) => assert.ok(value));
  store.set(1, { cookie: { expires: new Date(0) } });
  store.sweep();
  store.get(1, (_, value) => assert.equal(value, null));
});

test("an explicit quantity is saved before success, even for an unchecked item", async () => {
  const { client, transport } = fixture();
  let saved;
  const existing = { checked: false, quantity: "2", save: async () => {
    await new Promise(resolve => setImmediate(resolve));
    saved = existing.quantity;
  }};
  client.client.getListByName = name => ({ name, getItemByName: () => existing });
  const result = await transport().shopping({ action: "add_item", name: "rice", quantity: "500 g" });
  assert.ok(!result.isError);
  assert.equal(saved, "500 g");
});
