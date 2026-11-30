import { providerOf, type VoiceProvider } from "./voice";

const VOICE_PROFILE_KEYS = ["VOICE_ID", "VOICE_MODEL", "VOICE_API_KEY"] as const;
type VoiceProfileKey = (typeof VOICE_PROFILE_KEYS)[number];
type VoiceProfiles = Partial<Record<VoiceProvider, Partial<Record<VoiceProfileKey, string>>>>;

export const VOICE_PROFILE_PREFIX = "voice:profile:";
export const VOICE_WORKER_OWNER_KEY = "voice:worker_owner";

export function isVoiceProfileKey(key: string): key is VoiceProfileKey {
  return VOICE_PROFILE_KEYS.some(field => field === key);
}

export function voiceProfileSettingKey(provider: VoiceProvider, key: VoiceProfileKey): string {
  return `${VOICE_PROFILE_PREFIX}${provider}:${key}`;
}

export function parseVoiceOwner(raw: string | undefined): VoiceProvider | null {
  return providerOf({ VOICE_PROVIDER: raw } as Env);
}

export function parseVoiceProfiles(rows: readonly { key: string; value: string }[]): VoiceProfiles {
  const profiles: VoiceProfiles = {};
  for (const row of rows) {
    if (!row.key.startsWith(VOICE_PROFILE_PREFIX)) continue;
    const [name, field, extra] = row.key.slice(VOICE_PROFILE_PREFIX.length).split(":");
    const provider = parseVoiceOwner(name);
    if (provider && field && extra === undefined && isVoiceProfileKey(field)) (profiles[provider] ??= {})[field] = row.value;
  }
  return profiles;
}

type LegacyVoice = {
  workerEnv: Env;
  saved: Record<string, string>;
  profiles: VoiceProfiles;
  workerOwner: string | undefined;
  save(key: string, value: string): void;
  remove(key: string): void;
};

/** Assign the old shared settings before changing the provider. Write each copy before dropping its old row. */
export function migrateLegacyVoice({ workerEnv, saved, profiles, workerOwner, save, remove }: LegacyVoice) {
  const active = parseVoiceOwner(saved.VOICE_PROVIDER ?? workerEnv.VOICE_PROVIDER);
  let owner = providerOf(workerEnv) ?? parseVoiceOwner(workerOwner);
  if (active) {
    for (const key of VOICE_PROFILE_KEYS) {
      if (!Object.hasOwn(saved, key)) continue;
      const value = saved[key];
      if (!profiles[active]?.[key] && value.trim()) {
        save(voiceProfileSettingKey(active, key), value);
        (profiles[active] ??= {})[key] = value;
      }
      remove(`env:${key}`);
      delete saved[key];
    }
    // Older deployments could set a Worker secret and pick a provider only on the web door.
    if (!owner && VOICE_PROFILE_KEYS.some(key => workerEnv[key]?.trim())) {
      save(VOICE_WORKER_OWNER_KEY, active);
      owner = active;
    }
  }
  return { active, workerOwner: owner };
}

/** Project only the selected provider's profile into the existing voice configuration API. */
export function withVoiceProfile(saved: Record<string, string>, profiles: VoiceProfiles, active: VoiceProvider | null): Record<string, string> {
  const selected = { ...saved };
  for (const key of VOICE_PROFILE_KEYS) delete selected[key];
  return active ? Object.assign(selected, profiles[active]) : selected;
}

/** Keep Worker defaults on the provider they belong to, including when settings are shown in the browser. */
export function voiceProfileEnv(workerEnv: Env, active: VoiceProvider | null, workerOwner: VoiceProvider | null): Env {
  if (active && active === workerOwner) return workerEnv;
  return new Proxy(workerEnv, {
    get: (target, key) => typeof key === "string" && isVoiceProfileKey(key) ? "" : Reflect.get(target, key)
  });
}
