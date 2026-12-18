import { describe, it, expect } from 'vitest';
import {
  Drawing, History, rgba, Raster, addFrame, deleteFrame, moveFrame, setFrameDuration, renderFrames,
  encodeGif, lzw, buildSpritesheet, splitFrames, toSvg, writeAseprite, readAseprite, isAseprite, flatten,
} from '../src';

const RED = rgba(255, 0, 0), BLUE = rgba(0, 0, 255), SEMI = rgba(0, 255, 0, 128);

function setup(w = 4, h = 4) {
  const d = Drawing.create({ width: w, height: h });
  return { d, l: d.layers()[0].id, f: d.frames()[0].id, h: new History() };
}
const commit = (h: History, c: ReturnType<Drawing['change']>, label = 'x') => h.push({ label, time: 0, info: c.info, ops: c.ops() });

/** Minimal GIF decoder, written independently of the encoder, for round-trip checks. */
function decodeGif(b: Uint8Array) {
  expect(String.fromCharCode(...b.subarray(0, 6))).toBe('GIF89a');
  const w = b[6] | (b[7] << 8), h = b[8] | (b[9] << 8);
  const packed = b[10];
  const size = 1 << ((packed & 7) + 1);
  const pal: number[][] = [];
  let p = 13;
  for (let i = 0; i < size; i++, p += 3) pal.push([b[p], b[p + 1], b[p + 2]]);
  const frames: { delay: number; transparent: number | null; idx: number[] }[] = [];
  let gce = { delay: 0, transparent: null as number | null };
  let loop: number | null = null;
  while (b[p] !== 0x3b) {
    if (b[p] === 0x21) {
      const label = b[p + 1];
      if (label === 0xf9) gce = { delay: b[p + 4] | (b[p + 5] << 8), transparent: b[p + 3] & 1 ? b[p + 6] : null };
      if (label === 0xff) loop = b[p + 16] | (b[p + 17] << 8);
      p += 2;
      while (b[p]) p += b[p] + 1;
      p++;
    } else if (b[p] === 0x2c) {
      p += 10;
      const min = b[p++];
      const data: number[] = [];
      while (b[p]) { data.push(...b.subarray(p + 1, p + 1 + b[p])); p += b[p] + 1; }
      p++;
      frames.push({ ...gce, idx: unlzw(data, min, w * h) });
    } else throw new Error('bad block ' + b[p]);
  }
  return { w, h, pal, frames, loop };
}
function unlzw(data: number[], min: number, n: number) {
  const clear = 1 << min, eoi = clear + 1;
  let size = min + 1, dict: number[][] = [], prev: number[] | null = null;
  const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict[i] = [i]; dict[clear] = []; dict[eoi] = []; size = min + 1; prev = null; };
  reset();
  const out: number[] = [];
  let bit = 0;
  const read = () => { let v = 0; for (let i = 0; i < size; i++, bit++) v |= ((data[bit >> 3] >> (bit & 7)) & 1) << i; return v; };
  for (;;) {
    const code = read();
    if (code === clear) { reset(); continue; }
    if (code === eoi) break;
    let entry: number[];
    if (code < dict.length) entry = dict[code];
    else if (prev) entry = [...prev, prev[0]];
    else throw new Error('bad code');
    out.push(...entry);
    if (prev) dict.push([...prev, entry[0]]);
    prev = entry;
    if (dict.length === 1 << size && size < 12) size++;
  }
  expect(out.length).toBe(n);
  return out;
}

describe('frames', () => {
  it('adds, duplicates, reorders, times and deletes frames with undo', () => {
    const { d, l, f, h } = setup();
    let c = d.change({ tool: 'pencil' }); c.setPixel(l, f, 0, 0, RED); commit(h, c);
    c = d.change({ tool: 'frame' });
    const dup = addFrame(c, { afterId: f, copyFrom: f });
    commit(h, c);
    expect(d.frames().map((x) => x.id)).toEqual([f, dup]);
    expect(d.getPixel(l, dup, 0, 0)).toBe(RED);
    c = d.change({ tool: 'frame' }); const empty = addFrame(c, { afterId: f }); commit(h, c);
    expect(d.frames().map((x) => x.id)).toEqual([f, empty, dup]);
    expect(d.getPixel(l, empty, 0, 0)).toBe(0);
    c = d.change({ tool: 'frame' }); moveFrame(c, dup, -1); commit(h, c);
    expect(d.frames().map((x) => x.id)).toEqual([f, dup, empty]);
    c = d.change({ tool: 'frame' }); moveFrame(c, f, 1); commit(h, c);
    expect(d.frames().map((x) => x.id)).toEqual([dup, f, empty]);
    c = d.change({ tool: 'frame' }); setFrameDuration(c, f, 5); commit(h, c);
    expect(d.frames().find((x) => x.id === f)!.duration).toBe(10); // clamped
    c = d.change({ tool: 'frame' }); expect(deleteFrame(c, dup)).toBe(f); commit(h, c);
    expect(d.frames()).toHaveLength(2);
    h.undo(d);
    expect(d.getPixel(l, dup, 0, 0)).toBe(RED);
    for (let i = 0; i < 5; i++) h.undo(d);
    expect(d.frames().map((x) => x.id)).toEqual([f]);
    const only = d.change({ tool: 'frame' });
    expect(deleteFrame(only, f)).toBeNull();
  });
});

describe('GIF', () => {
  it('LZW round-trips long and repetitive data (table resets)', () => {
    const data = new Uint8Array(70000);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 5)) % 13;
    expect(unlzw([...lzw(data, 4)], 4, data.length)).toEqual([...data]);
  });
  it('encodes an animation with transparency, delays and looping', () => {
    const { d, l, f } = setup(3, 2);
    const c = d.change({ tool: 'x' });
    c.setPixel(l, f, 0, 0, RED); c.setPixel(l, f, 1, 0, SEMI);
    const f2 = addFrame(c, { copyFrom: f, duration: 250 });
    c.setPixel(l, f2, 2, 1, BLUE);
    const gif = decodeGif(encodeGif(renderFrames(d).map((x) => ({ raster: x.raster, delay: x.duration })), { loop: 0 }));
    expect([gif.w, gif.h, gif.loop, gif.frames.length]).toEqual([3, 2, 0, 2]);
    expect(gif.frames.map((x) => x.delay)).toEqual([10, 25]);
    const color = (fi: number, i: number) => {
      const fr = gif.frames[fi];
      return fr.idx[i] === fr.transparent ? null : gif.pal[fr.idx[i]];
    };
    expect(color(0, 0)).toEqual([255, 0, 0]);
    expect(color(0, 1)).toEqual([0, 255, 0]); // alpha 128 stays visible, opaque
    expect(color(0, 2)).toBeNull();
    expect(color(1, 5)).toEqual([0, 0, 255]);
    expect(color(0, 5)).toBeNull();
  });
  it('reduces art with more than 256 colours and scales up', () => {
    const r = new Raster(32, 32);
    for (let i = 0; i < r.data.length; i++) r.data[i] = rgba(i & 255, (i >> 2) & 255, (i * 3) & 255);
    const gif = decodeGif(encodeGif([{ raster: r, delay: 100 }], { scale: 2 }));
    expect([gif.w, gif.h, gif.pal.length]).toEqual([64, 64, 256]);
  });
});

describe('spritesheets and SVG', () => {
  it('packs frames in a grid with padding and describes them', () => {
    const r = (c: number) => new Raster(2, 2).fill(c);
    const frames = [RED, BLUE, RED].map((c, i) => ({ id: String(i), duration: 100 + i, raster: r(c) }));
    const { raster, json } = buildSpritesheet(frames, { layout: 'grid', columns: 2, padding: 1, scale: 2, name: 'run' });
    expect([raster.width, raster.height]).toEqual([9, 9]);
    expect(json.frames[2].frame).toEqual({ x: 0, y: 5, w: 4, h: 4 });
    expect(json.frames[1].duration).toBe(101);
    expect(raster.get(5, 0)).toBe(BLUE);
    expect(raster.get(4, 0)).toBe(0);
    expect(splitFrames(buildSpritesheet(frames, { layout: 'column' }).raster, 2, 2).map((x) => x.get(0, 0))).toEqual([RED, BLUE, RED]);
  });
  it('writes merged runs per colour', () => {
    const r = new Raster(3, 2);
    r.set(0, 0, RED); r.set(1, 0, RED); r.set(2, 1, SEMI);
    const svg = toSvg(r, 10);
    expect(svg).toContain('width="30" height="20" viewBox="0 0 3 2"');
    expect(svg).toContain('<path fill="#ff0000" d="M0 0h2v1h-2z"/>');
    expect(svg).toContain('fill="#00ff00" fill-opacity="0.502" d="M2 1h1v1h-1z"');
  });
});

describe('Aseprite', () => {
  it('round-trips layers, frames, durations and pixels', () => {
    const { d, l, f } = setup(5, 3);
    const c = d.change({ tool: 'x' });
    c.setPixel(l, f, 1, 1, RED);
    c.create('layers', 'top-layer', { name: 'Ink ✎', visible: false, locked: true, opacity: 0.5, isReference: true, order: 1 });
    c.setPixel('top-layer', f, 4, 2, SEMI);
    const f2 = addFrame(c, { copyFrom: f, duration: 333 });
    c.setPixel(l, f2, 0, 0, BLUE);
    const bytes = writeAseprite(d);
    expect(isAseprite(bytes)).toBe(true);
    expect(new DataView(bytes.buffer).getUint32(0, true)).toBe(bytes.length);
    const back = readAseprite(bytes);
    expect([back.width, back.height]).toEqual([5, 3]);
    const ls = back.layers(), fs = back.frames();
    expect(ls.map((x) => [x.name, x.visible, x.locked, x.isReference])).toEqual([['Layer 1', true, false, false], ['Ink ✎', false, true, true]]);
    expect(ls[1].opacity).toBeCloseTo(0.5, 2);
    expect(fs.map((x) => x.duration)).toEqual([100, 333]);
    expect(back.getPixel(ls[0].id, fs[0].id, 1, 1)).toBe(RED);
    expect(back.getPixel(ls[0].id, fs[1].id, 0, 0)).toBe(BLUE);
    expect(back.getPixel(ls[0].id, fs[0].id, 0, 0)).toBe(0);
    expect(back.getPixel(ls[1].id, fs[1].id, 4, 2)).toBe(SEMI);
    expect(flatten(back, fs[1].id).get(1, 1)).toBe(RED);
  });
  it('rejects other files', () => {
    expect(() => readAseprite(new Uint8Array(200))).toThrow('Not an Aseprite file');
  });
});
