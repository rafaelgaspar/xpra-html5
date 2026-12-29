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

const source = (name) => readFileSync(new URL(`../html5/js/${name}`, import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setImmediate(resolve));

class FakeWebTransport {
  constructor() {
    this.close_calls = 0;
    this.ready = new Promise((resolve, reject) => {
      this.accept = resolve;
      this.refuse = reject;
    });
    this.closed = new Promise((resolve) => {
      this.end = resolve;
    });
    this.data = new Promise((resolve) => {
      this.end_stream = () => resolve({done: true});
    });
  }

  async createBidirectionalStream() {
    return {
      readable: {getReader: () => ({read: () => this.data})},
      writable: {getWriter: () => ({write() {}})},
    };
  }

  close() {
    this.close_calls++;
    this.end();
    this.end_stream();
  }
}

// a protocol with a pending connection, and the packets it delivers:
function connect() {
  const transports = [];
  const context = vm.createContext({
    console: {log() {}, error() {}},
    setTimeout: () => 1,
    clearTimeout() {},
    CONNECT_TIMEOUT: 1000,
    Utilities: {obfuscateURL: (url) => url},
    WebTransport: class extends FakeWebTransport {
      constructor() {
        super();
        transports.push(this);
      }
    },
  });
  vm.runInContext(`${source("WebTransport.js")}\nthis.XpraWebTransportProtocol = XpraWebTransportProtocol;`, context);
  const protocol = new context.XpraWebTransportProtocol();
  const packets = [];
  protocol.set_packet_handler((packet) => packets.push([...packet]));
  protocol.open("https://localhost/");
  return {protocol, packets, transport: transports[0]};
}

test("closing ends the session, without any more events", async () => {
  const {protocol, packets, transport} = connect();
  transport.accept();
  await settle();
  assert.deepEqual(packets, [["open"]]);
  protocol.close();
  protocol.terminate();
  await settle();
  assert.equal(transport.close_calls, 1);
  assert.deepEqual(packets, [["open"]]);
});

test("the client is told when the server ends the session", async () => {
  const {packets, transport} = connect();
  transport.accept();
  await settle();
  transport.end();
  await settle();
  assert.deepEqual(packets, [["open"], ["close", "transport closed"]]);
});

test("the client is told when the connection is refused", async () => {
  const {packets, transport} = connect();
  transport.refuse(new Error("refused"));
  await settle();
  // the code is needed so that the client does not wait for a `close` event:
  assert.deepEqual(packets, [["error", "Error: refused", 0]]);
});

test("closing whilst connecting", async () => {
  const {protocol, packets, transport} = connect();
  protocol.close();
  transport.accept();
  await settle();
  assert.equal(transport.close_calls, 1);
  assert.deepEqual(packets, []);
});

test("protocol errors close the connection", async () => {
  const {protocol, packets, transport} = connect();
  transport.accept();
  await settle();
  protocol.rQ.push(new Uint8Array(8));
  protocol.process_receive_queue();
  await settle();
  assert.equal(transport.close_calls, 1);
  assert.equal(packets.length, 2);
  assert.equal(packets[1][0], "close");
  assert.match(packets[1][1], /invalid packet header/);
});

test("every protocol class can be terminated", () => {
  // `XpraClient.close_protocol` calls it for all of them
  const document = {};
  const context = vm.createContext({window: {document}, document, console});
  vm.runInContext(`${source("Protocol.js")}\n${source("WebTransport.js")}
    this.classes = [XpraProtocolWorkerHost, XpraProtocol, XpraWebTransportProtocol];`, context);
  for (const protocol_class of context.classes) {
    assert.equal(typeof new protocol_class().terminate, "function", protocol_class.name);
  }
});
