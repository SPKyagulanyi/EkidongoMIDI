import { describe, expect, it } from 'vitest';
import { familyOf, gmVoiceFor, voiceFromName } from '../src/index.ts';

describe('voices for imported Yamaha parts', () => {
  it('keeps the program of regular (GM-numbered) Yamaha voices', () => {
    expect(gmVoiceFor('Gt Riff', 'phrase', 27, 0)).toBe(27);
    expect(gmVoiceFor('Chord1', 'chord', 4, undefined)).toBe(4); // a name without an instrument
    expect(gmVoiceFor('Pad', 'pad', 48, 0)).toBe(48); // strings are a fine "pad"
  });

  it('uses the name for Mega Voices, whose program numbers are not GM', () => {
    expect(gmVoiceFor('Bass', 'bass', 17, 8)).toBe(33); // was Percussive Organ
    expect(gmVoiceFor('MuteGt', 'phrase', 18, 8)).toBe(28); // was Rock Organ
    expect(gmVoiceFor('Chord1', 'chord', 3, 8)).toBe(27); // no instrument in the name: the usual guitar
  });

  it('lets a clear name win over a program from another family', () => {
    expect(gmVoiceFor('Bass', 'bass', 17, 0)).toBe(33);
    expect(gmVoiceFor('Organ', 'chord', 27, 0)).toBe(16);
    expect(gmVoiceFor('Strs', 'pad', 0, 0)).toBe(48);
  });

  it('chooses a voice when the style sets no program at all', () => {
    expect(gmVoiceFor('Bass', 'bass', undefined, undefined)).toBe(33);
    expect(gmVoiceFor('Phrase 2', 'phrase', undefined, undefined)).toBe(27);
    expect(gmVoiceFor('Pad', 'pad', undefined, undefined)).toBe(89);
  });

  it('reads common Yamaha part names', () => {
    const p = (n: string) => voiceFromName(n)?.program;
    expect(['NylonGt', 'CleanGt', 'MtGtr', 'DistGtr', 'EPiano', 'Pf Maj', 'StrRoot', 'SynBass', 'Accordion', 'Brass'].map(p))
      .toEqual([24, 27, 28, 30, 4, 0, 48, 38, 21, 61]);
    expect(voiceFromName('Chord1')).toBeNull();
    expect(familyOf(17)).toBe('organ');
  });
});
