const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const InputManager = require(path.join(__dirname, "..", "dist", "runtime", "main", "InputManager.js"))
  .default;

const { normalizeInputEventPayload } = require(path.join(
  __dirname,
  "..",
  "dist",
  "runtime",
  "shared",
  "validation",
  "inputEventValidation.js"
));

test("InputManager.broadcast sends only normalized input-event payloads", () => {
  const sent = { dashboard: [], projector: [] };

  const mkWindow = (bucket) => ({
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (_channel, payload) => {
        bucket.push(payload);
      },
    },
  });

  const dash = mkWindow(sent.dashboard);
  const proj = mkWindow(sent.projector);

  const prevNow = Date.now;
  try {
    Date.now = () => 1700000000000;

    const mgr = new InputManager(dash, proj);
    mgr.broadcast("track-selection", { source: "midi", note: 60, channel: 1, velocity: 0.5 });

    assert.equal(sent.dashboard.length, 1);
    assert.equal(sent.projector.length, 1);

    const expected = normalizeInputEventPayload({
      type: "track-selection",
      data: { source: "midi", note: 60, channel: 1, velocity: 0.5, timestamp: 1700000000 },
    });
    assert.ok(expected);
    assert.deepEqual(sent.dashboard[0], expected);
    assert.deepEqual(sent.projector[0], expected);
  } finally {
    Date.now = prevNow;
  }
});

test("InputManager.getAvailableMIDIDevices returns [] when WebMIDI enable throws", async () => {
  const prev = global.__nwWrldWebMidiOverride;
  try {
    global.__nwWrldWebMidiOverride = {
      enabled: false,
      inputs: [],
      enable: () => {
        throw new Error("enable failed");
      },
    };

    const devices = await InputManager.getAvailableMIDIDevices();
    assert.deepEqual(devices, []);
  } finally {
    if (prev === undefined) delete global.__nwWrldWebMidiOverride;
    else global.__nwWrldWebMidiOverride = prev;
  }
});

test("InputManager.getAvailableMIDIDevices returns [] when WebMIDI inputs getter throws", async () => {
  const prev = global.__nwWrldWebMidiOverride;
  try {
    const mock = {
      enabled: true,
      enable: (_arg) => {},
    };
    Object.defineProperty(mock, "inputs", {
      get() {
        throw new Error("inputs unavailable");
      },
    });
    global.__nwWrldWebMidiOverride = mock;

    const devices = await InputManager.getAvailableMIDIDevices();
    assert.deepEqual(devices, []);
  } finally {
    if (prev === undefined) delete global.__nwWrldWebMidiOverride;
    else global.__nwWrldWebMidiOverride = prev;
  }
});

test("InputManager.initialize rejects safely when WebMIDI enable throws", async () => {
  const prev = global.__nwWrldWebMidiOverride;
  try {
    global.__nwWrldWebMidiOverride = {
      enabled: false,
      inputs: [],
      enable: () => {
        throw new Error("enable failed");
      },
      addListener: () => {},
      removeListener: () => {},
      getInputById: () => null,
      getInputByName: () => null,
    };

    const mkWindow = () => ({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: () => {} },
    });
    const mgr = new InputManager(mkWindow(), mkWindow());
    await assert.rejects(
      mgr.initialize({
        type: "midi",
        deviceName: "IAC Driver Bus 1",
        trackSelectionChannel: 2,
        methodTriggerChannel: 1,
        velocitySensitive: false,
        noteMatchMode: "pitchClass",
        port: 8000,
      }),
      /enable failed/
    );
  } finally {
    if (prev === undefined) delete global.__nwWrldWebMidiOverride;
    else global.__nwWrldWebMidiOverride = prev;
  }
});

test("InputManager.getAvailableMIDIDevices resolves [] when WebMIDI enable never calls callback (timeout)", async () => {
  const prev = global.__nwWrldWebMidiOverride;
  const prevTimeoutEnv = process.env.NW_WRLD_WEBMIDI_ENABLE_TIMEOUT_MS;
  try {
    process.env.NW_WRLD_WEBMIDI_ENABLE_TIMEOUT_MS = "1";

    let enableCalls = 0;
    global.__nwWrldWebMidiOverride = {
      enabled: false,
      inputs: [],
      enable: () => {
        enableCalls += 1;
      },
    };

    const devices1 = await InputManager.getAvailableMIDIDevices();
    const devices2 = await InputManager.getAvailableMIDIDevices();
    assert.deepEqual(devices1, []);
    assert.deepEqual(devices2, []);
    assert.equal(enableCalls, 2);
  } finally {
    if (prevTimeoutEnv === undefined) delete process.env.NW_WRLD_WEBMIDI_ENABLE_TIMEOUT_MS;
    else process.env.NW_WRLD_WEBMIDI_ENABLE_TIMEOUT_MS = prevTimeoutEnv;
    if (prev === undefined) delete global.__nwWrldWebMidiOverride;
    else global.__nwWrldWebMidiOverride = prev;
  }
});

test("InputManager.attachProjectorWindow rebinds projector broadcast target", () => {
  const dashboardEvents = [];
  const projectorAEvents = [];
  const projectorBEvents = [];

  const mkWindow = (bucket) => ({
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (_channel, payload) => bucket.push(payload),
    },
  });

  const prevNow = Date.now;
  try {
    Date.now = () => 1700000001000;
    const dash = mkWindow(dashboardEvents);
    const projectorA = mkWindow(projectorAEvents);
    const projectorB = mkWindow(projectorBEvents);
    const mgr = new InputManager(dash, projectorA);

    mgr.broadcast("method-trigger", { source: "midi", note: 64, channel: 1, velocity: 1 });
    assert.equal(projectorAEvents.length, 1);
    assert.equal(projectorBEvents.length, 0);

    mgr.attachProjectorWindow(projectorB);
    mgr.broadcast("method-trigger", { source: "midi", note: 65, channel: 1, velocity: 1 });
    assert.equal(projectorAEvents.length, 1);
    assert.equal(projectorBEvents.length, 1);
    assert.equal(dashboardEvents.length, 2);
  } finally {
    Date.now = prevNow;
  }
});


test("preparation passes the input boundary only with a mapped target source", () => {
  const prepare = (data) => normalizeInputEventPayload({ type: "track-prepare", data });
  assert.equal(
    prepare({ source: "midi", note: 60, velocity: 100, channel: 3 }).type,
    "track-prepare"
  );
  const osc = { source: "osc", address: "/prepare/sa04", identifier: "/track/sa04" };
  assert.equal(prepare(osc).data.identifier, "/track/sa04");
  assert.equal(prepare({ ...osc, identifier: "" }), null);
  assert.equal(prepare({ source: "audio", channelName: "low", velocity: 100 }), null);
});

test("OSC prepare targets the matching track address without selecting it", async (t) => {
  const { UDPPort } = require("osc");
  const open = t.mock.method(UDPPort.prototype, "open", () => {});
  const events = [];
  const mgr = new InputManager(null, {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (_channel, event) => events.push([event.type, event.data.identifier]),
    },
  });
  await mgr.initOSC({ port: 8000 });
  const port = open.mock.calls[0].this;
  port.emit("message", { address: "/prepare/sa04", args: [{ value: 0 }] });
  port.emit("message", { address: "/prepare/sa04" });
  port.emit("message", { address: "/track/sa04" });
  assert.deepEqual(events, [
    ["track-prepare", "/track/sa04"],
    ["track-selection", "/track/sa04"],
  ]);
});
