// @ai Qariah (#2088): Qariah is a place to share audio files only while
// `userUploads` is on. With the flag off, no screen lists an imported file.
// app.config.js cannot read featureFlags.ts, and the native trees are
// committed, so this suite holds the four places together.

import fs from 'fs';
import path from 'path';

import plist from '@expo/plist';

import {isFeatureEnabled} from '../featureFlags';

const ROOT = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const uploadsOn = isFeatureEnabled('userUploads');

const {expo} = require('../../app.config.js');
const shareOptions = expo.plugins.find(
  (p: unknown) => Array.isArray(p) && p[0] === 'expo-share-intent',
)[1];

// Off is a predicate that matches no type. A file count of 0 does not hide the
// extension: iOS 27.2 showed it for audio files, or for text and links
// (dictionary version 2).
const RULE_ON = {NSExtensionActivationSupportsFileWithMaxCount: 10};
const RULE_OFF =
  'SUBQUERY(extensionItems, $item, SUBQUERY($item.attachments, $file, ' +
  'ANY $file.registeredTypeIdentifiers UTI-CONFORMS-TO ' +
  '"org.qariah.no-shared-type").@count >= 1).@count >= 1';
const rule = uploadsOn ? RULE_ON : RULE_OFF;

describe('the audio share target follows userUploads', () => {
  it('app.config.js: the Android filters and the iOS rule', () => {
    expect(Boolean(shareOptions.disableAndroid)).toBe(!uploadsOn);
    expect(shareOptions.iosActivationRules).toEqual(rule);
  });

  it('the committed Android manifest', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    for (const action of ['SEND', 'SEND_MULTIPLE']) {
      expect(manifest.includes(`"android.intent.action.${action}"`)).toBe(
        uploadsOn,
      );
    }
  });

  it('the committed iOS share extension', () => {
    const info = plist.parse(
      read('ios/ShareExtension/ShareExtension-Info.plist'),
    );
    expect(
      info.NSExtension.NSExtensionAttributes.NSExtensionActivationRule,
    ).toEqual(rule);
  });
});
