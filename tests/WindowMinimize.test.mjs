/*
 * This file is part of Xpra.
 * Copyright (C) 2026 Antoine Martin <antoine@xpra.org>
 * Licensed under MPL 2.0, see:
 * http://www.mozilla.org/MPL/2.0/
 *
 * Run with: node --test tests/
 */

import assert from "node:assert/strict";
import {
  readFileSync
} from "node:fs";
import {
  test
} from "node:test";
import vm from "node:vm";

const element = new Proxy({}, {
  get: () => () => element,
});
const context = vm.createContext({
  window: {},
  console,
  jQuery: () => element,
});
for (const name of ["Constants", "Window", "Client"]) {
  vm.runInContext(readFileSync(new URL(`../html5/js/${name}.js`, import.meta.url), "utf8"), context);
}
vm.runInContext("Object.assign(this, { XpraWindow, XpraClient });", context);

function fake_client(attributes) {
  const client = Object.create(context.XpraClient.prototype);
  const win = Object.create(context.XpraWindow.prototype);
  Object.assign(win, {
    client,
    wid: 1,
    metadata: {},
    minimized: false,
    override_redirect: false,
    tray: false,
    windowtype: [],
    client_properties: {},
    get_internal_geometry: () => ({
      x: 10,
      y: 20,
      w: 300,
      h: 200,
    }),
    ...attributes,
  });
  client.id_to_window = {
    1: win,
  };
  client.debug = () => {};
  client.sent = [];
  client.send = (packet) => client.sent.push(JSON.parse(JSON.stringify(packet)));
  client.set_focus = () => {};
  client.auto_focus = () => {};
  client.iconic = (iconic) => {
    client.sent = [];
    client._process_window_metadata(["window-metadata", 1, {
      iconic
    }]);
    return client.sent;
  };
  return client;
}

test("the server is told when the application minimizes or restores its window", () => {
  const client = fake_client();
  const win = client.id_to_window[1];
  assert.deepEqual(client.iconic(true), [
    ["window-unmap", 1, true]
  ]);
  assert.equal(win.minimized, true);
  assert.deepEqual(client.iconic(false), [
    ["window-map", 1, 10, 20, 300, 200, {}]
  ]);
  assert.equal(win.minimized, false);
});

test("the server is not told what it already knows", () => {
  const client = fake_client();
  assert.deepEqual(client.iconic(false), []);
  client.id_to_window[1].toggle_minimized();
  // this is how the server responds:
  assert.deepEqual(client.iconic(true), []);
  assert.equal(client.id_to_window[1].minimized, true);
});

test("only regular windows are unmapped", () => {
  for (const attribute of ["override_redirect", "tray"]) {
    const client = fake_client({
      [attribute]: true,
    });
    assert.deepEqual(client.iconic(true), []);
    assert.equal(client.id_to_window[1].minimized, true);
  }
});

test("the server is told which windows are hidden to show the desktop", () => {
  const client = fake_client();
  const window1 = client.id_to_window[1];
  const add_window = (wid, attributes) => {
    client.id_to_window[wid] = Object.assign(Object.create(context.XpraWindow.prototype), window1, {
      wid,
      ...attributes,
    });
  };
  add_window(2, {});
  add_window(3, {
    minimized: true
  });
  add_window(4, {
    override_redirect: true
  });
  client.focused_wid = 2;
  let focus = 0;
  client.auto_focus = () => {
    focus++;
    client.focused_wid = 0;
  };
  const show_desktop = (show) => {
    client.sent = [];
    client._process_show_desktop(["display-show-desktop", show]);
    return client.sent;
  };
  const unmapped = [
    ["window-unmap", 1, false],
    ["window-unmap", 2, false],
  ];
  assert.deepEqual(show_desktop(true), unmapped);
  assert.equal(focus, 1);
  // already hidden:
  assert.deepEqual(show_desktop(true), []);
  // the user restores a window:
  client.id_to_window[2].toggle_minimized();
  assert.deepEqual(show_desktop(false), [
    ["window-map", 1, 10, 20, 300, 200, {}]
  ]);
  assert.equal(client.id_to_window[3].minimized, true);
  assert.equal(focus, 2);
  assert.deepEqual(show_desktop(false), []);
});
