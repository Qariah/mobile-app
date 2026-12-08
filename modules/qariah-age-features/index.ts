// @ai Qariah (RFC-027, #1068): Play Age Signals getApplicableAgeFeatures().
//
// Android only. On iOS, on web, and when the module did not link, it resolves
// with null ("unknown"), and the caller then asks for nothing.

import {Platform} from 'react-native';

interface NativeShape {
  getApplicableAgeFeaturesAsync(): Promise<string[]>;
}

let native: NativeShape | null = null;
if (Platform.OS === 'android') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    native =
      (require('./src/QariahAgeFeaturesModule').default as NativeShape) ?? null;
  } catch {
    native = null;
  }
}

/** The feature names (for example 'MANDATORY_SHARING'), or null when unknown. */
export async function getApplicableAgeFeaturesAsync(): Promise<
  string[] | null
> {
  if (!native) return null;
  return native.getApplicableAgeFeaturesAsync();
}
