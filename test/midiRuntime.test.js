const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { parseMidiTriggerValue, normalizeNoteMatchMode, buildMidiConfig, createMidiConfigCache } = require(
  path.join(__dirname, "..", "dist", "runtime", "shared", "midi", "midiUtils.js")
);

const MidiPlayback = require(
  path.join(__dirname, "..", "dist", "runtime", "shared", "midi", "midiPlayback.js")
).default;

test("midiUtils: normalizeNoteMatchMode preserves exactNote else defaults to pitchClass", () => {
  assert.equal(normalizeNoteMatchMode("exactNote"), "exactNote");
  assert.equal(normalizeNoteMatchMode("pitchClass"), "pitchClass");
  assert.equal(normalizeNoteMatchMode(null), "pitchClass");
});

test("midiUtils: parseMidiTriggerValue pitchClass accepts note names", () => {
  assert.equal(parseMidiTriggerValue("G#7", "pitchClass"), 8);
  assert.equal(parseMidiTriggerValue("C", "pitchClass"), 0);
});

test("midiUtils: parseMidiTriggerValue exactNote accepts numeric strings", () => {
  assert.equal(parseMidiTriggerValue("60", "exactNote"), 60);
  assert.equal(parseMidiTriggerValue("999", "exactNote"), null);
});

test("midiUtils: buildMidiConfig maps midi pitchClass trigger keys deterministically", () => {
  const tracks = [{ name: "T1", trackSlot: "ch1" }];
  const globalMappings = {
    input: { noteMatchMode: "pitchClass" },
    trackMappings: { midi: { pitchClass: { ch1: "C" } } },
  };
  const cfg = buildMidiConfig(tracks, globalMappings, "midi");
  assert.equal(cfg.trackTriggersMap["0"], "T1");
});

test("midiUtils: createMidiConfigCache reuses output for identical references and rebuilds on change", () => {
  const cache = createMidiConfigCache();
  const tracks = [{ name: "T1", trackSlot: "ch1", channelMappings: { "1": 1, "2": 2 } }];
  const globalMappings = {
    input: { noteMatchMode: "pitchClass" },
    trackMappings: { midi: { pitchClass: { ch1: "C" } } },
    channelMappings: { midi: { pitchClass: { "1": "D", "2": "E" } } },
  };

  const a = cache.get(tracks, globalMappings, "midi");
  assert.deepEqual(a, buildMidiConfig(tracks, globalMappings, "midi"));
  assert.equal(cache.get(tracks, globalMappings, "midi"), a);

  const tracksCopy = [...tracks];
  const b = cache.get(tracksCopy, globalMappings, "midi");
  assert.notEqual(b, a);
  assert.deepEqual(b, a);

  const c = cache.get(tracksCopy, globalMappings, "osc");
  assert.notEqual(c, b);
  assert.deepEqual(c, buildMidiConfig(tracksCopy, globalMappings, "osc"));

  const mappingsCopy = { ...globalMappings };
  const d = cache.get(tracksCopy, mappingsCopy, "osc");
  assert.notEqual(d, c);
  assert.deepEqual(d, c);
});

test("midiPlayback: smoke (empty channels) play/pause/stop are non-throwing and stop calls callback", () => {
  const engine = new MidiPlayback();
  let stops = 0;
  engine.setOnStopCallback(() => {
    stops += 1;
  });
  engine.load([], 120);
  assert.equal(stops, 1);
  assert.equal(engine.isPlaying, false);
  engine.play();
  assert.equal(engine.isPlaying, true);
  engine.pause();
  assert.equal(engine.isPlaying, false);
  engine.stop();
  assert.equal(stops, 2);
});

test("midiPlayback: load falls back to 120bpm for invalid bpm inputs", () => {
  const engine = new MidiPlayback();
  engine.load([], NaN);
  assert.equal(engine.bpm, 120);
  engine.load([], 0);
  assert.equal(engine.bpm, 120);
  engine.load([], -1);
  assert.equal(engine.bpm, 120);
  engine.load([], "120");
  assert.equal(engine.bpm, 120);
});

test("large sets have numeric OSC addresses without overriding explicit routes or wrapping MIDI", () => {
  const tracks = Array.from({ length: 202 }, (_, i) => ({ name: "T" + (i + 1), trackSlot: i + 1 }));
  const mappings = {
    input: { noteMatchMode: "exactNote" },
    trackMappings: {
      osc: { 1: "/track/201", 55: "/track/sa55", 200: "" },
      midi: { exactNote: { 1: 60, 202: 0 } },
    },
  };
  const osc = buildMidiConfig(tracks, mappings, "osc").trackTriggersMap;
  assert.equal(osc["/track/202"], "T202");
  assert.equal(buildMidiConfig(tracks, {}, "osc").trackTriggersMap["/track/202"], "T202");
  assert.equal(osc["/track/201"], "T1");
  assert.equal(osc["/track/sa55"], "T55");
  assert.equal(osc["/track/200"], undefined);
  assert.deepEqual(buildMidiConfig(tracks, mappings, "midi").trackTriggersMap, { 60: "T1", 0: "T202" });
});
