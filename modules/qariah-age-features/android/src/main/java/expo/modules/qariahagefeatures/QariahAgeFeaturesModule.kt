package expo.modules.qariahagefeatures

import com.google.android.play.agesignals.AgeSignalsManagerFactory
import com.google.android.play.agesignals.ApplicableAgeFeaturesRequest
import com.google.android.play.agesignals.model.ApplicableAgeFeature
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Qariah (RFC-027, #1068): the one Play Age Signals 0.0.6 call that
 * expo-age-range 58.0.3 does not have. getApplicableAgeFeatures() says which
 * age features apply to the current user, for example MANDATORY_SHARING in
 * California and Brazil from 2027-01-01. The app asks for the age signal only
 * when the list holds MANDATORY_SHARING.
 *
 * Resolves with the feature names, or rejects with the Play error. Remove this
 * module when an expo-age-range release has the method.
 */
class QariahAgeFeaturesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("QariahAgeFeatures")

    AsyncFunction("getApplicableAgeFeaturesAsync") { promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.reject("ERR_AGE_FEATURES_NO_CONTEXT", "No application context", null)
        return@AsyncFunction
      }
      try {
        AgeSignalsManagerFactory.create(context)
          .getApplicableAgeFeatures(ApplicableAgeFeaturesRequest.builder().build())
          .addOnSuccessListener { result ->
            // The API gives int constants; JS gets names. An unknown constant
            // keeps its number, so a new feature never reads as MANDATORY_SHARING.
            promise.resolve(
              result.features().map { feature ->
                if (feature == ApplicableAgeFeature.MANDATORY_SHARING) "MANDATORY_SHARING" else feature.toString()
              },
            )
          }
          .addOnFailureListener { error ->
            promise.reject("ERR_AGE_FEATURES_FAILED", error.message, error)
          }
      } catch (error: Throwable) {
        promise.reject("ERR_AGE_FEATURES_FAILED", error.message, error)
      }
    }
  }
}
