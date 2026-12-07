/** True inside the Flex iPhone/Android app (Capacitor shell adds "FlexApp" to the user-agent). */
export const isNativeApp = () => typeof navigator !== "undefined" && /\bFlexApp\b/.test(navigator.userAgent);
/** iOS app: App Store rules forbid selling digital plans outside Apple's In-App Purchase. */
export const isIosApp = () => isNativeApp() && /iPhone|iPad|iPod/.test(navigator.userAgent);
