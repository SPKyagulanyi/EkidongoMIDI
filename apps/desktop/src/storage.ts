/**
 * Everything the app keeps on this computer (localStorage): the keys in one place, and safe reads
 * (a damaged value reads as the fallback instead of throwing).
 */
export const KEYS = {
  ports: 'ekidongo.ports',
  style: 'ekidongo.style',
  settings: 'ekidongo.settings',
  /** Path of the player's own SoundFont; absent = the built-in MuseScore General. */
  soundfont: 'ekidongo.soundfont',
  /** Pedals, pads and keys learned as app controls. */
  controls: 'ekidongo.controls',
  controller: 'ekidongo.controllerPort',
  controllerLights: 'ekidongo.controllerLights',
  remoteOn: 'ekidongo.remoteOn',
  loopOffset: 'ekidongo.loopOffset',
  /** Style parts played by plugin instruments, and the plugins last found. */
  pluginParts: 'ekidongo.pluginParts',
  pluginList: 'ekidongo.pluginList',
  remotePin: 'ekidongo.remotePin',
  eq: 'ekidongo.eq',
  resume: 'ekidongo.resume',
  styleVolumes: 'ekidongo.styleVolumes',
  favoriteVoices: 'ekidongo.favoriteVoices',
  language: 'ekidongo.language',
  harmony: 'ekidongo.harmony',
  keyboardSwitch: 'ekidongo.keyboardSwitch',
} as const;

/** The saved value, or `fallback` when there is none or it can't be read. */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}
