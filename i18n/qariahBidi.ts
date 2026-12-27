// @ai-generated
// Qariah (TECH_DEBT #310): keep a Latin run, such as a handle or a licence id,
// in its own order inside Arabic text. Without an isolate, the bidi algorithm
// moves neutral characters at its ends: "@OKKHALIL3" showed as "OKKHALIL3@".

const FIRST_STRONG_ISOLATE = '⁨';
const POP_DIRECTIONAL_ISOLATE = '⁩';

/**
 * `text` inside a first-strong isolate (U+2068 … U+2069). The marks are
 * invisible, and they change nothing in left-to-right text.
 */
export function isolate(text: string): string {
  return `${FIRST_STRONG_ISOLATE}${text}${POP_DIRECTIONAL_ISOLATE}`;
}

const RIGHT_TO_LEFT_MARK = '\u200F';
const STRONG_LETTER = /\p{L}/u;
const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;

/**
 * `text` with a right-to-left mark (U+200F) at its start, when it is
 * right-to-left text that starts with a Latin word ("Android: يستمر …"). The
 * native text views take the paragraph direction from the first letter, so
 * without the mark such a line shows its first word at the wrong end (#2020).
 * All other text comes back as it is. The mark is invisible.
 */
export function rtlParagraph(text: string): string {
  const first = text.match(STRONG_LETTER)?.[0];
  if (!first || RTL_LETTER.test(first) || !RTL_LETTER.test(text)) {
    return text;
  }
  return `${RIGHT_TO_LEFT_MARK}${text}`;
}
