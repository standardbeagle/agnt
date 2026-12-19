// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { bootLayout } from './load-bundle.js';

let rt;
afterEach(() => rt.close());
function boot() { return rt = bootLayout(undefined, false); }

describe('E4: field-semantics table (independent of serialiser)', () => {
  it('parses repeat, line names (multi & trailing & case-kept), minmax, fit-content, subgrid, auto-fill/auto-fit and keywords', async () => {
    const t = await boot();
    const { parseTrackList } = t.se._css;

    // 1. Line names with multiple names per bracket, trailing names, case preserved
    const pNames = parseTrackList('[MainStart sidebar] 240px [MainEnd ContentStart] 1fr [OuterEnd]');
    expect(pNames).toEqual({
      kind: 'tracks',
      items: [
        { kind: 'track', names: ['MainStart', 'sidebar'], track: { type: 'length', value: 240, unit: 'px' } },
        { kind: 'track', names: ['MainEnd', 'ContentStart'], track: { type: 'fr', value: 1, unit: 'fr' } },
      ],
      trailingNames: ['OuterEnd'],
    });

    // 2. Integer repeat() with internal line names and trailing names
    const pRep = parseTrackList('repeat(3, [ColStart] 1fr [ColEnd])');
    expect(pRep).toEqual({
      kind: 'tracks',
      items: [
        {
          kind: 'repeat',
          names: [],
          count: 3,
          tracks: [
            { kind: 'track', names: ['ColStart'], track: { type: 'fr', value: 1, unit: 'fr' } },
          ],
          trailingNames: ['ColEnd'],
        },
      ],
      trailingNames: [],
    });

    // 3. repeat(auto-fill, ...) and repeat(auto-fit, ...)
    const pAutoFill = parseTrackList('repeat(auto-fill, minmax(200px, 1fr))');
    expect(pAutoFill).toEqual({
      kind: 'tracks',
      items: [
        {
          kind: 'repeat',
          names: [],
          count: 'auto-fill',
          tracks: [
            {
              kind: 'track',
              names: [],
              track: {
                type: 'minmax',
                min: { type: 'length', value: 200, unit: 'px' },
                max: { type: 'fr', value: 1, unit: 'fr' },
              },
            },
          ],
          trailingNames: [],
        },
      ],
      trailingNames: [],
    });

    const pAutoFit = parseTrackList('repeat(auto-fit, minmax(12rem, 1fr))');
    expect(pAutoFit.items[0].count).toBe('auto-fit');
    expect(pAutoFit.items[0].tracks[0].track.min).toEqual({ type: 'length', value: 12, unit: 'rem' });

    // 4. minmax(0, 1fr), fit-content(), percentage, auto, min-content, max-content
    const pMix = parseTrackList('minmax(0, 1fr) fit-content(300px) fit-content(40%) 25% auto min-content max-content');
    expect(pMix).toEqual({
      kind: 'tracks',
      items: [
        { kind: 'track', names: [], track: { type: 'minmax', min: { type: 'length', value: 0, unit: '' }, max: { type: 'fr', value: 1, unit: 'fr' } } },
        { kind: 'track', names: [], track: { type: 'fit-content', limit: { type: 'length', value: 300, unit: 'px' } } },
        { kind: 'track', names: [], track: { type: 'fit-content', limit: { type: 'percentage', value: 40, unit: '%' } } },
        { kind: 'track', names: [], track: { type: 'percentage', value: 25, unit: '%' } },
        { kind: 'track', names: [], track: { type: 'auto' } },
        { kind: 'track', names: [], track: { type: 'min-content' } },
        { kind: 'track', names: [], track: { type: 'max-content' } },
      ],
      trailingNames: [],
    });

    // 5. subgrid and none
    expect(parseTrackList('subgrid')).toEqual({ kind: 'subgrid', items: [], trailingNames: [], raw: 'subgrid' });
    expect(parseTrackList('subgrid [MainStart] [MainEnd]')).toEqual({
      kind: 'subgrid', items: [], trailingNames: [], raw: 'subgrid [MainStart] [MainEnd]',
    });
    expect(parseTrackList('none')).toEqual({ kind: 'none', items: [], trailingNames: [] });
    expect(parseTrackList('')).toEqual({ kind: 'none', items: [], trailingNames: [] });
  });
});

describe('E4: round-trip table and refusals', () => {
  it('round-trips valid track lists faithfully and refuses invalid/unsupported syntax', async () => {
    const t = await boot();
    const { parseTrackList, serialiseTrackList } = t.se._css;

    const roundTrips = [
      'none',
      'subgrid',
      'subgrid [NavStart] [NavEnd]',
      '200px 1fr 2fr',
      '10rem 25% auto min-content max-content',
      'minmax(0, 1fr) minmax(100px, max-content)',
      'minmax(0px, 1.5fr) fit-content(240px) fit-content(50%)',
      'repeat(3, 1fr)',
      'repeat(2, [ColStart] 100px [ColMid] 1fr [ColEnd]) [OuterEnd]',
      'repeat(auto-fill, minmax(200px, 1fr))',
      'repeat(auto-fit, minmax(12rem, 1fr))',
      '[HeaderStart Rail] 240px [RailEnd MainStart] minmax(0, 1fr) [MainEnd]',
    ];

    for (const css of roundTrips) {
      const parsed = parseTrackList(css);
      expect(parsed, `parse(${css})`).not.toBeNull();
      const out = serialiseTrackList(parsed);
      expect(out, `serialise(parse(${css}))`).toBe(css);
      expect(parseTrackList(out), `reparse(${out})`).toEqual(parsed);
    }

    const refused = [
      'env(safe-area-inset-left) 1fr',
      'unknownfn(100px) 1fr',
      'calc(100% - 20px) 1fr',
      'var(--grid-cols)',
      '-10px 1fr',
      '-1fr 1fr',
      'minmax(1fr, 200px)', // fr invalid in min position
      'minmax(100px)', // missing second arg
      'fit-content(1fr)', // fr invalid in fit-content
      'repeat(0, 1fr)', // count must be >= 1
      'repeat(1.5, 1fr)', // count must be integer
      'repeat(2, repeat(2, 1fr))', // nested repeat invalid
      '[span] 1fr', // reserved line name
      '[a] [b] 1fr', // adjacent line-name brackets
      '[only-names]', // no tracks
      '[unclosed 1fr',
    ];
    for (const bad of refused) {
      expect(parseTrackList(bad), `should refuse: ${bad}`).toBeNull();
    }
  });
});

describe('E4: control type detection', () => {
  it('returns {type: "tracks"} for grid-template-columns/rows and keeps gaps numeric', async () => {
    const t = await boot();
    expect(t.se.detectControlType('grid-template-columns', '1fr 1fr').type).toBe('tracks');
    expect(t.se.detectControlType('grid-template-rows', '100px auto').type).toBe('tracks');
    expect(t.se.detectControlType('column-gap', '16px').type).toBe('numeric');
    expect(t.se.detectControlType('row-gap', '12px').type).toBe('numeric');
    expect(t.se.detectControlType('gap', '16px').type).toBe('numeric');
  });
});
