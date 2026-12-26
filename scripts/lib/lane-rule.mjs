// @ai
//
// scripts/lib/lane-rule.mjs — the native and dependency paths (decisions L3 and D1 A).
// ---------------------------------------------------------------------------
// Owner decision 2026-12-12 (D1 A, proposal https://claude.ai/artifact/LnEWkVHLS3J3LzUu5UkaCs):
// a PR merges when CI passes, the paths below included. No path needs `Lane: train` any more;
// only an upstream sync does (scripts/pr-contract.mjs trainReasons). The PR contract notes
// these paths, and the nightly build of the head tests them. The history follows.
//
// Owner decision 2026-12-10 ("A B C", then "L3"; plan
// https://claude.ai/artifact/945ScPN7Nn1tR9aNTSab31): a PR with no native change and no
// dependency change is low risk. It may take `Lane: session` and merge as soon as every
// check on its head commit passes. It takes no train slot and has no count limit. The next
// train's head build tests it; a red head bisects and reverts as before.
//
// `Lane: train` stays required only for:
//   - ios/ and android/;
//   - native code under modules/ (*.swift, *.kt, *.java, *.m, *.mm, *.h, a podspec, a
//     gradle file, each file under modules/<name>/ios/ or android/, and
//     expo-module.config.json), and a podspec anywhere;
//   - plugins/ (the Expo config plugins), and the config plugin of a module
//     (modules/<name>/app.plugin.js, modules/<name>/plugin/);
//   - a dependency change of package.json (the caller compares the dependency keys);
//   - a lock file: package-lock.json, yarn.lock, Podfile.lock;
//   - an upstream sync (the caller reads the branch and the label).
// The seam paths (adopt.upstreamSync.seamPaths) and every other path no longer force the
// train lane. `lanes` of docs/operations/auto-sprint-policy.json may replace the lists.

export const DEFAULT_LANE_RULE = {
  nativePrefixes: ['ios/', 'android/'],
  nativeModulePrefix: 'modules/',
  nativeModuleRe:
    '\\.(swift|kt|kts|java|m|mm|h|podspec|gradle)$|^modules/[^/]+/(ios|android)/|^modules/[^/]+/expo-module\\.config\\.json$',
  podspecRe: '\\.podspec$',
  pluginPrefixes: ['plugins/'],
  modulePluginRe: '^modules/[^/]+/(app\\.plugin\\.[cm]?js|plugin/)',
  lockFileRe: '(^|/)(package-lock\\.json|yarn\\.lock|Podfile\\.lock)$',
};

export function laneRule(policy = {}) {
  return {...DEFAULT_LANE_RULE, ...(policy?.lanes?.trainPaths || {})};
}

/**
 * Why one path needs the train lane, or null. package.json is not judged here: only its
 * dependency keys count (the caller has the two versions).
 */
export function trainPathReason(p, policy = {}) {
  const r = laneRule(policy);
  const path = String(p || '');
  if (new RegExp(r.lockFileRe).test(path)) return `${path} (lock file)`;
  if (r.nativePrefixes.some(x => path.startsWith(x))) return `${path} (native)`;
  if (
    path.startsWith(r.nativeModulePrefix) &&
    new RegExp(r.nativeModuleRe).test(path)
  )
    return `${path} (native module code)`;
  if (new RegExp(r.podspecRe).test(path)) return `${path} (podspec)`;
  if (
    r.pluginPrefixes.some(x => path.startsWith(x)) ||
    new RegExp(r.modulePluginRe).test(path)
  )
    return `${path} (config plugin)`;
  return null;
}
