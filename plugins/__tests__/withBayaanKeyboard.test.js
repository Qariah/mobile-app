/**
 * Unit tests for plugins/withBayaanKeyboard.js: the app delegate methods
 * that hand iPad keyboard shortcuts to modules/bayaan-keyboard.
 */

const fs = require('fs');
const path = require('path');
const {addKeyboardToAppDelegate} = require('../withBayaanKeyboard');

// The committed native tree must match what the plugin would generate.
// @ai Qariah: the app folder is ios/Qariah.
const IOS = path.join(__dirname, '..', '..', 'ios');
const APP_DELEGATE = fs.readFileSync(
  path.join(
    IOS,
    fs.existsSync(path.join(IOS, 'Bayaan')) ? 'Bayaan' : 'Qariah',
    'AppDelegate.swift',
  ),
  'utf8',
);

function stripKeyboard(src) {
  return src
    .replace(
      /\n {2}\/\/ @bayaan-keyboard start\n[\s\S]*?\/\/ @bayaan-keyboard end\n/,
      '',
    )
    .replace('internal import BayaanKeyboard\n', '');
}

describe('addKeyboardToAppDelegate', () => {
  it('leaves the committed app delegate unchanged', () => {
    expect(addKeyboardToAppDelegate(APP_DELEGATE)).toBe(APP_DELEGATE);
  });

  it('turns an app delegate without the shortcuts into the committed one', () => {
    const stripped = stripKeyboard(APP_DELEGATE);
    expect(stripped).not.toContain('KeyCommandCenter');
    expect(addKeyboardToAppDelegate(stripped)).toBe(APP_DELEGATE);
  });

  it('adds the block and the import once', () => {
    const out = addKeyboardToAppDelegate(stripKeyboard(APP_DELEGATE));
    expect(addKeyboardToAppDelegate(out)).toBe(out);
    expect(out.match(/@bayaan-keyboard start/g)).toHaveLength(1);
    expect(out.match(/internal import BayaanKeyboard/g)).toHaveLength(1);
    expect(out).toContain(
      'override func buildMenu(with builder: UIMenuBuilder)',
    );
    expect(out).toContain(
      '@objc func bayaanKeyCommand(_ sender: UIKeyCommand)',
    );
  });

  it('throws when an anchor is missing', () => {
    const stripped = stripKeyboard(APP_DELEGATE);
    expect(() =>
      addKeyboardToAppDelegate(
        stripped.replace('didFinishLaunchingWithOptions: launchOptions)', ''),
      ),
    ).toThrow(/BLOCK_ANCHOR/);
    expect(() =>
      addKeyboardToAppDelegate(
        stripped.replace('import ReactAppDependencyProvider\n', ''),
      ),
    ).toThrow(/IMPORT_ANCHOR/);
  });
});

// @ai Qariah #2036: the UIKit header gives `repeatBehavior` no availability, so
// a bare call compiles, and it crashes every iPad below iOS 26.
describe('KeyCommandCenter.swift', () => {
  const swift = fs.readFileSync(
    path.join(
      __dirname,
      '../../modules/bayaan-keyboard/ios/KeyCommandCenter.swift',
    ),
    'utf8',
  );

  it('sets repeatBehavior only inside an iOS 26 availability check', () => {
    const uses = swift.match(/\.repeatBehavior\b/g) ?? [];
    const guarded =
      swift.match(
        /if #available\(iOS 26(?:\.0)?, \*\) \{\s*key\.repeatBehavior\b/g,
      ) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    expect(guarded).toHaveLength(uses.length);
  });

  // #2065: below iOS 26 UIKit repeats every command while its key is held.
  it('drops a repeat of a non-repeatable command below iOS 26', () => {
    const perform = swift.match(/public func perform\([\s\S]*?\n {2}\}/)?.[0];
    expect(perform).toMatch(
      /if #unavailable\(iOS 26\.0\), !command\.repeatable, heldKey\.isRepeat\(of: command\.id\) \{ return \}\s*send\?\(command\.id\)/,
    );
  });

  // GameController needs a moment to connect: without an early start, the
  // first key held after a launch repeats once.
  it('starts the held-key filter when JS attaches', () => {
    const attach = swift.match(/func attach\([\s\S]*?\n {2}\}/)?.[0];
    expect(attach).toContain('heldKey.start()');
  });
});
