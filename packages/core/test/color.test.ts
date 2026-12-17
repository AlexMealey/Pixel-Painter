import { describe, it, expect } from 'vitest';
import { rgba, unpack, toHex, fromHex, hsvToRgb, rgbToHsv, blendOver, nearestColor, shade } from '../src';

describe('color', () => {
  it('packs and unpacks', () => {
    const c = rgba(255, 128, 1, 200);
    expect(unpack(c)).toEqual([255, 128, 1, 200]);
    expect(c).toBeGreaterThan(0);
  });
  it('hex round-trips', () => {
    expect(toHex(fromHex('#ff8001')!)).toBe('#ff8001');
    expect(fromHex('#abc')).toBe(rgba(0xaa, 0xbb, 0xcc));
    expect(toHex(fromHex('11223344')!)).toBe('#11223344');
    expect(fromHex('nope')).toBeNull();
  });
  it('hsv round-trips', () => {
    for (const [r, g, b] of [[255, 0, 0], [12, 200, 99], [0, 0, 0], [255, 255, 255], [10, 20, 250]]) {
      const [h, s, v] = rgbToHsv(r, g, b);
      expect(hsvToRgb(h, s, v)).toEqual([r, g, b]);
    }
  });
  it('blends over', () => {
    expect(blendOver(rgba(0, 0, 0), rgba(255, 255, 255, 255))).toBe(rgba(255, 255, 255));
    expect(unpack(blendOver(rgba(0, 0, 0), rgba(255, 255, 255, 128)))[0]).toBe(128);
    expect(blendOver(0, rgba(10, 20, 30, 255), 0.5)).toBe(rgba(10, 20, 30, 128));
  });
  it('finds nearest palette colour', () => {
    expect(nearestColor(rgba(250, 10, 10), [rgba(0, 0, 0), rgba(255, 0, 0), rgba(0, 255, 0)])).toBe(rgba(255, 0, 0));
  });
  it('shades lighter and darker', () => {
    const base = rgba(100, 100, 100);
    expect(unpack(shade(base, 0.1))[0]).toBeGreaterThan(100);
    expect(unpack(shade(base, -0.1))[0]).toBeLessThan(100);
  });
});
