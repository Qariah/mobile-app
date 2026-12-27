// @ai-generated
import {isolate, rtlParagraph} from '../qariahBidi';

it('wraps a run in a first-strong isolate', () => {
  expect(isolate('@OKKHALIL3')).toBe('⁨@OKKHALIL3⁩');
});

it('keeps the visible text unchanged', () => {
  expect(isolate('AGPL-3.0').replace(/[⁨⁩]/g, '')).toBe('AGPL-3.0');
});

describe('rtlParagraph', () => {
  it('puts a right-to-left mark before Arabic text that starts with a Latin word', () => {
    expect(rtlParagraph('Android: يستمر التشغيل')).toBe(
      '\u200FAndroid: يستمر التشغيل',
    );
    expect(rtlParagraph('«iPad»: تخطيط')).toBe('\u200F«iPad»: تخطيط');
  });

  it.each(['يستمر التشغيل على Android', '«دراسة الكلمات»', 'A new fix', '3.2'])(
    'keeps %s as it is',
    text => {
      expect(rtlParagraph(text)).toBe(text);
    },
  );
});
