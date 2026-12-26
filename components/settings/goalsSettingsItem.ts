// @ai-generated
// Qariah (Goals MVP, #1839; design-spec.md §6): the "Goals" row of the
// Settings list, the last row of the "Quran" section. `branding.settingsRouteNames`
// routes it to app/(tabs)/(d.settings)/goals.tsx.
import type {TFunction} from 'i18next';
import {isQariahFeatureEnabled} from '@/config/qariahFeatureFlags';
import type {SettingsItem} from '@/components/settings/settingsItems';

/** The `type` of the row and its route name. */
export const GOALS_SETTINGS_TYPE = 'goals';

/** The row, or no row when the `goals` flag is off. */
export function getGoalsSettingsItems(
  t: TFunction<['settings', 'common', 'qariah']>,
): SettingsItem[] {
  if (!isQariahFeatureEnabled('goals')) return [];
  return [
    {
      title: t('qariah:goals.title'),
      type: GOALS_SETTINGS_TYPE,
      description: t('qariah:goals.settings.desc'),
      icon: 'target',
      iconType: 'feather',
    },
  ];
}
