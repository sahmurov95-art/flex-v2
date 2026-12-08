export type SettingsSection =
  | "profile"
  | "appearance"
  | "personalization"
  | "account"
  | "credits"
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
  | "team"
  | "teams"
  | "finance"
  | "services";

const IDS: readonly string[] = ["profile", "appearance", "personalization", "account", "credits", "connectors", "privacy", "legal", "support", "tasks", "notifications", "about", "admin", "system", "costs", "plans", "inbox", "errors", "team", "teams", "finance", "services"];

export const isSettingsSection = (s: string): s is SettingsSection => IDS.includes(s);
