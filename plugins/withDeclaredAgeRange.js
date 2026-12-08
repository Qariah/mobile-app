// @ai Qariah (RFC-027, #1070): the iOS entitlement for Apple's Declared Age
// Range API (expo-age-range). expo-age-range 58.0.3 has no config plugin, so
// this one keeps the entitlement through `expo prebuild --clean`.
// The App IDs com.qariah.app and com.qariah.app.beta have the capability
// (owner, 2026-12-05, #1453).
const {withEntitlementsPlist} = require('expo/config-plugins');

const KEY = 'com.apple.developer.declared-age-range';

function withDeclaredAgeRange(config) {
  return withEntitlementsPlist(config, cfg => {
    cfg.modResults[KEY] = true;
    return cfg;
  });
}

module.exports = withDeclaredAgeRange;
module.exports.KEY = KEY;
