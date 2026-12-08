import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MatchRecord, StandingRow, TemplateType } from './types.js';
import { aggregateStandings, normalizeUnicodeSkeleton } from './scoring.js';

export interface SavedTeam {
  id: string;
  name: string;
  normalizedKey: string;
  logoFile?: string; // filename inside data/logos/
  updatedAt: string;
}

export interface ChannelConfig {
  slotChannelId?: string;
  livescoreChannelId?: string;
  resultChannelId?: string;
  passChannelId?: string;
  logoChannelId?: string;
  extraLogoChannelIds?: string[];
  commandChannelId?: string;
  slotInputChannelId?: string;
  idPassRoleId?: string;
  checkinEmoji: string;
}

export interface RoomConfig {
  password: string;
  waitMinutes: number;
  startTime: string; // e.g. "20:30"
  dateText: string;  // e.g. "08.12.2026"
  maps: string[];
  lastRoomId?: string;
}

export interface SheetsConfig {
  ownerEmail: string;
  spreadsheetUrl: string;
  spreadsheetId: string;
  appsScriptUrl: string;
  syncSecret: string;
  autoSync: boolean;
  lastSyncedAt?: string;
  lastSyncDirection?: 'pull' | 'push';
  lastSyncSummary?: string;
}

export interface AntiScamConfig {
  enabled: boolean;
  logChannelId?: string;
  exemptChannelIds: string[];
  blockInvites: boolean;
  blockFourImageScam: boolean;
  blockCrossChannelBurst: boolean;
  timeoutMinutes: number;
  blockedCount: number;
}

export interface AntiNukeConfig {
  enabled: boolean;
  logChannelId?: string;
  whitelistUserIds: string[];
  allowOrganizerVoiceChannels: boolean;
  maxBansPerMinute: number;
  maxKicksPerMinute: number;
  maxTextChannelDeletesPerMinute: number;
  maxVoiceChannelDeletesPerMinute: number;
  maxRoleDeletesPerMinute: number;
  blockUnauthorizedBots: boolean;
  blockUnauthorizedWebhooks: boolean;
  punishment: 'strip_and_timeout' | 'strip_only' | 'kick';
  blockedCount: number;
}

export interface ScrimStoreData {
  title: string;
  season: string;
  totalMatches: number;
  activeTemplate: TemplateType;
  teams: SavedTeam[];
  slots: Array<{ slotNumber: number; teamName: string }>; // slotNumber 2..25 (#3..#22 go on image, others in text)
  matches: Record<number, MatchRecord>;
  channels: ChannelConfig;
  room: RoomConfig;
  sheets: SheetsConfig;
  antiScam: AntiScamConfig;
  antiNuke: AntiNukeConfig;
}

export const PROJECT_ROOT = process.cwd();
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const LOGOS_DIR = path.join(DATA_DIR, 'logos');
export const STORE_FILE = path.join(DATA_DIR, 'store.json');

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(LOGOS_DIR, { recursive: true });
}

function defaultDateText(): string {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function createDefaultStore(): ScrimStoreData {
  return {
    title: 'SAT EMULATOR SERIES',
    season: 'SEZON 4',
    totalMatches: 4,
    activeTemplate: 'livescore_purple',
    teams: [],
    slots: [],
    matches: {},
    channels: {
      slotChannelId: '1483158595787821068',
      livescoreChannelId: '1483158692760387807',
      resultChannelId: '1483158757147152606',
      passChannelId: '1577405759090597969',
      logoChannelId: '1579655998983901265',
      extraLogoChannelIds: ['969977606336282684', '1578020565178912858', '1577403997730644089'],
      slotInputChannelId: '1579656101966909603',
      commandChannelId: '1579656165422399509',
      checkinEmoji: '✅',
    },
    room: {
      password: 'SAT',
      waitMinutes: 6,
      startTime: '20:30',
      dateText: defaultDateText(),
      maps: ['Erangel', 'Miramar', 'Erangel', 'Miramar'],
    },
    sheets: {
      ownerEmail: 'satorganization27@gmail.com',
      spreadsheetUrl: '',
      spreadsheetId: '',
      appsScriptUrl: '',
      syncSecret: randomBytes(20).toString('hex'),
      autoSync: false,
    },
    antiScam: {
      enabled: true,
      logChannelId: '966124659504463953',
      exemptChannelIds: ['1483172151048671383', '1579644323207717005', '1579644470285181050'],
      blockInvites: true,
      blockFourImageScam: true,
      blockCrossChannelBurst: true,
      timeoutMinutes: 1440,
      blockedCount: 0,
    },
    antiNuke: {
      enabled: true,
      logChannelId: '966124659504463953',
      whitelistUserIds: [],
      allowOrganizerVoiceChannels: true,
      maxBansPerMinute: 10,
      maxKicksPerMinute: 10,
      maxTextChannelDeletesPerMinute: 2,
      maxVoiceChannelDeletesPerMinute: 5,
      maxRoleDeletesPerMinute: 2,
      blockUnauthorizedBots: true,
      blockUnauthorizedWebhooks: true,
      punishment: 'strip_and_timeout',
      blockedCount: 0,
    },
  };
}

let cachedStore: ScrimStoreData | null = null;

export function loadStore(): ScrimStoreData {
  if (cachedStore) return cachedStore;
  ensureDirs();
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<ScrimStoreData>;
      const def = createDefaultStore();
      const hadSecret = Boolean(raw.sheets?.syncSecret);
      cachedStore = {
        ...def,
        ...raw,
        channels: { ...def.channels, ...(raw.channels ?? {}) },
        room: { ...def.room, ...(raw.room ?? {}) },
        sheets: {
          ...def.sheets,
          ...(raw.sheets ?? {}),
          ownerEmail: raw.sheets?.ownerEmail?.trim() || def.sheets.ownerEmail,
          syncSecret: raw.sheets?.syncSecret?.trim() || def.sheets.syncSecret,
        },
        antiScam: {
          ...def.antiScam,
          ...(raw.antiScam ?? {}),
          exemptChannelIds: Array.isArray(raw.antiScam?.exemptChannelIds)
            ? raw.antiScam.exemptChannelIds
            : def.antiScam.exemptChannelIds,
        },
        antiNuke: {
          ...def.antiNuke,
          ...(raw.antiNuke ?? {}),
          whitelistUserIds: Array.isArray(raw.antiNuke?.whitelistUserIds)
            ? raw.antiNuke.whitelistUserIds
            : def.antiNuke.whitelistUserIds,
        },
        teams: Array.isArray(raw.teams) ? raw.teams : [],
        slots: Array.isArray(raw.slots) ? raw.slots : [],
        matches: raw.matches && typeof raw.matches === 'object' ? raw.matches : {},
      };
      if (!hadSecret) saveStore(cachedStore);
      return cachedStore;
    }
  } catch (err) {
    console.warn('[Store] store.json okunamadi, varsayilan yukleniyor:', err);
  }
  cachedStore = createDefaultStore();
  saveStore(cachedStore);
  return cachedStore;
}

export function saveStore(data?: ScrimStoreData): ScrimStoreData {
  ensureDirs();
  const toSave = data ?? loadStore();
  cachedStore = toSave;
  const tmpFile = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(toSave, null, 2), 'utf8');
  fs.renameSync(tmpFile, STORE_FILE);
  return toSave;
}

function stableTeamKey(teamName: string): string {
  const skel = normalizeUnicodeSkeleton(teamName);
  if (skel.length >= 2) return skel;
  // Fallback deterministic hex key for symbol-only or 1-char team names
  let hash = 2166136261;
  for (const ch of teamName.trim().toLowerCase()) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `u_${(hash >>> 0).toString(16)}`;
}

export function slugifyLogoName(teamName: string): string {
  return stableTeamKey(teamName);
}

export function upsertTeam(
  teamName: string,
  logoBuffer?: Buffer,
  logoExt = '.png',
  deferSave = false
): SavedTeam {
  const store = loadStore();
  const cleanName = teamName.trim();
  const key = stableTeamKey(cleanName);
  let team = store.teams.find((t) => t.normalizedKey === key);

  let logoFile = team?.logoFile;
  if (logoBuffer && logoBuffer.length > 0) {
    ensureDirs();
    const safeExt = logoExt.startsWith('.') ? logoExt.toLowerCase() : `.${logoExt.toLowerCase()}`;
    const ext = ['.png', '.jpg', '.jpeg', '.webp'].includes(safeExt) ? safeExt : '.png';
    logoFile = `${slugifyLogoName(cleanName)}${ext}`;
    fs.writeFileSync(path.join(LOGOS_DIR, logoFile), logoBuffer);
  }

  const now = new Date().toISOString();
  if (team) {
    team.name = cleanName;
    if (logoFile) team.logoFile = logoFile;
    team.updatedAt = now;
  } else {
    team = {
      id: `tm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      normalizedKey: key,
      logoFile,
      updatedAt: now,
    };
    store.teams.push(team);
  }
  if (!deferSave) {
    store.teams.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    saveStore(store);
  }
  return team;
}

export function deleteTeam(teamId: string): boolean {
  const store = loadStore();
  const idx = store.teams.findIndex((t) => t.id === teamId);
  if (idx === -1) return false;
  const [removed] = store.teams.splice(idx, 1);
  if (removed?.logoFile) {
    const p = path.join(LOGOS_DIR, removed.logoFile);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }
  saveStore(store);
  return true;
}

export function findTeamLogoPath(teamName: string): string | undefined {
  const store = loadStore();
  const key = stableTeamKey(teamName);
  if (!key) return undefined;
  const match =
    store.teams.find((t) => t.normalizedKey === key) ??
    (key.length >= 3 && !key.startsWith('u_')
      ? store.teams.find(
          (t) =>
            t.normalizedKey.length >= 3 &&
            !t.normalizedKey.startsWith('u_') &&
            (t.normalizedKey.includes(key) || key.includes(t.normalizedKey))
        )
      : undefined);
  if (!match?.logoFile) return undefined;
  const full = path.join(LOGOS_DIR, match.logoFile);
  return fs.existsSync(full) ? full : undefined;
}

export function getPublicSnapshot(): {
  store: ScrimStoreData;
  standings: StandingRow[];
  matchCount: number;
  recommendedTemplate: TemplateType;
  recommendedSubtitle: string;
} {
  const store = loadStore();
  const totalMatches = Math.max(1, store.totalMatches || 4);
  const matchList = Object.values(store.matches).sort((a, b) => a.matchNumber - b.matchNumber);
  const standings = aggregateStandings(matchList);
  const matchCount = matchList.length;
  const recommendedTemplate: TemplateType =
    matchCount >= totalMatches
      ? 'result_red'
      : store.activeTemplate.startsWith('livescore')
        ? store.activeTemplate
        : 'livescore_purple';
  const recommendedSubtitle =
    matchCount >= totalMatches
      ? `FINAL RESULT · ${totalMatches} MAÇ TOPLAMI`
      : matchCount > 0
        ? `MATCH ${matchCount} / ${totalMatches} · CANLI TOPLAM`
        : 'HAZIR';
  return {
    store,
    standings,
    matchCount,
    recommendedTemplate,
    recommendedSubtitle,
  };
}
