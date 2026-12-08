import {NativeModule, requireNativeModule} from 'expo';

declare class QariahAgeFeaturesModule extends NativeModule {
  /** The Play Age Signals features that apply to this user (Android). */
  getApplicableAgeFeaturesAsync(): Promise<string[]>;
}

export default requireNativeModule<QariahAgeFeaturesModule>(
  'QariahAgeFeatures',
);
