export type SettingsSection =
  | "profile"
  | "appearance"
  | "personalization"
  | "account"
  | "credits"
  | "usage"
  | "connectors"
  | "privacy"
  | "legal"
  | "support"
  | "tasks"
  | "notifications"
  | "about"
  | "admin"
  | "system"
  | "costs"
  | "plans"
  | "inbox"
  | "errors"
  | "speed"
  | "team"
  | "teams"
  | "finance"
  | "services"
  | "knowledge";

const IDS: readonly string[] = ["profile", "appearance", "personalization", "account", "credits", "usage", "connectors", "privacy", "legal", "support", "tasks", "notifications", "about", "admin", "system", "costs", "plans", "inbox", "errors", "speed", "team", "teams", "finance", "services", "knowledge"];

export const isSettingsSection = (s: string): s is SettingsSection => IDS.includes(s);
