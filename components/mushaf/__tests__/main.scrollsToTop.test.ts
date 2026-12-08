// @ai
// Qariah (#1377): the vertical readers keep their page on a status bar tap.
// On the test iPhone a tap on the reader's settings button sent the List
// from page 440 to page 1; the iPad mini had the same defect (efe927551).
// Like `main.rotationStage.test.ts`, this reads the source: mounting
// `MushafViewer` would cost more mocking than the assertion is worth.
import {readFileSync} from 'fs';
import {join} from 'path';

const SOURCE = readFileSync(join(__dirname, '..', 'main.tsx'), 'utf8');

function element(tag: string): string {
  const start = SOURCE.search(new RegExp(`<${tag}\\s`));
  expect(start).toBeGreaterThan(-1);
  const end = SOURCE.indexOf('/>', start);
  expect(end).toBeGreaterThan(start);
  return SOURCE.slice(start, end);
}

describe('main.tsx: the status bar scroll of the vertical readers', () => {
  it('turns it off on every device', () => {
    expect(SOURCE).toMatch(/const scrollsToTop = false;/);
  });

  it('passes that value to both vertical readers', () => {
    // The readers default to on, so a reader without the prop scrolls back.
    expect(element('ContinuousMushafView')).toMatch(
      /scrollsToTop=\{scrollsToTop\}/,
    );
    expect(element('ContinuousListView')).toMatch(
      /scrollsToTop=\{scrollsToTop\}/,
    );
  });
});
