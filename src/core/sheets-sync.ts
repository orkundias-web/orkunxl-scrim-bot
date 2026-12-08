import { normalizeMatchTeams, validateMatch } from './scoring.js';
import { getPublicSnapshot, loadStore, saveStore, type RoomConfig } from './store.js';
import type { MatchRecord } from './types.js';

export interface SheetSyncPayload {
  slots?: Array<{ slotNumber?: number; teamName?: string }>;
  matches?:
    | Record<string, { matchNumber?: number; mapName?: string; teams?: Array<{ rank?: number; teamName?: string; kills?: number }> }>
    | Array<{ matchNumber?: number; mapName?: string; teams?: Array<{ rank?: number; teamName?: string; kills?: number }> }>;
  room?: Partial<RoomConfig>;
  totalMatches?: number;
}

const VALID_PUBLISH_MODES = new Set([
  'livescore_purple',
  'livescore_turquoise',
  'result_red',
  'result_red_v2',
  'slot_red',
  'slot_red_v2',
]);

let autoPushTimer: ReturnType<typeof setTimeout> | null = null;

export function extractSpreadsheetId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'docs.google.com') {
      return null;
    }
    const m = url.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{10,})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function validateAppsScriptUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || (host !== 'script.google.com' && host !== 'script.googleusercontent.com')) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function isValidPublishTemplate(val: unknown): val is
  | 'livescore_purple'
  | 'livescore_turquoise'
  | 'result_red'
  | 'result_red_v2'
  | 'slot_red'
  | 'slot_red_v2' {
  return typeof val === 'string' && VALID_PUBLISH_MODES.has(val);
}

export function parseCsv(rawText: string): string[][] {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function applySheetPayloadToStore(payload: SheetSyncPayload): {
  slotsCount: number;
  matchesCount: number;
  summary: string;
} {
  const store = loadStore();
  let slotsCount = store.slots.length;
  let matchesCount = Object.keys(store.matches).length;

  if (typeof payload.totalMatches === 'number' && Number.isInteger(payload.totalMatches)) {
    store.totalMatches = Math.max(1, Math.min(20, payload.totalMatches));
  }

  if (payload.room && typeof payload.room === 'object') {
    if (typeof payload.room.dateText === 'string' && payload.room.dateText.trim()) {
      store.room.dateText = payload.room.dateText.trim().slice(0, 32);
    }
    if (typeof payload.room.startTime === 'string' && payload.room.startTime.trim()) {
      store.room.startTime = payload.room.startTime.trim().slice(0, 16);
    }
    if (typeof payload.room.password === 'string' && payload.room.password.trim()) {
      store.room.password = payload.room.password.trim().slice(0, 32);
    }
    if (Number.isFinite(Number(payload.room.waitMinutes))) {
      store.room.waitMinutes = Math.max(0, Math.min(60, Number(payload.room.waitMinutes)));
    }
    if (typeof payload.room.lastRoomId === 'string') {
      store.room.lastRoomId = payload.room.lastRoomId.trim().slice(0, 32);
    }
    if (Array.isArray(payload.room.maps) && payload.room.maps.length > 0) {
      store.room.maps = payload.room.maps.map((m) => String(m || 'Erangel').trim() || 'Erangel').slice(0, 20);
    }
  }

  if (Array.isArray(payload.slots)) {
    const cleanedSlots: Array<{ slotNumber: number; teamName: string }> = [];
    let cursor = 3;
    for (const s of payload.slots) {
      if (!s || typeof s !== 'object') continue;
      const teamName = String(s.teamName ?? '').trim().slice(0, 40);
      if (!teamName) continue;
      const n = Number(s.slotNumber);
      const slotNumber = Number.isInteger(n) && n >= 2 && n <= 25 ? n : cursor++;
      if (slotNumber <= 25) {
        cleanedSlots.push({ slotNumber, teamName });
      }
    }
    store.slots = cleanedSlots.sort((a, b) => a.slotNumber - b.slotNumber);
    slotsCount = store.slots.length;
  }

  const incomingMatches: Array<{ matchNumber: number; mapName?: string; teams: Array<{ rank?: number; teamName?: string; kills?: number }> }> = [];
  if (Array.isArray(payload.matches)) {
    for (const m of payload.matches) {
      if (m && Number.isInteger(Number(m.matchNumber)) && Array.isArray(m.teams)) {
        incomingMatches.push({
          matchNumber: Number(m.matchNumber),
          mapName: m.mapName,
          teams: m.teams,
        });
      }
    }
  } else if (payload.matches && typeof payload.matches === 'object') {
    for (const [k, m] of Object.entries(payload.matches)) {
      const num = Number(m?.matchNumber ?? k);
      if (Number.isInteger(num) && m && Array.isArray(m.teams)) {
        incomingMatches.push({ matchNumber: num, mapName: m.mapName, teams: m.teams });
      }
    }
  }

  if (incomingMatches.length > 0) {
    const nextMatches: Record<number, MatchRecord> = {};
    for (const rawM of incomingMatches) {
      if (rawM.matchNumber < 1 || rawM.matchNumber > 20) continue;
      const cleanedTeams = rawM.teams
        .filter((t) => String(t?.teamName ?? '').trim().length > 0)
        .slice(0, 25)
        .map((t, idx) => ({
          rank: Number(t.rank) > 0 && Number(t.rank) <= 25 ? Number(t.rank) : idx + 1,
          teamName: String(t.teamName).trim().slice(0, 40),
          kills: Math.max(0, Math.min(99, Number(t.kills) || 0)),
        }));
      if (cleanedTeams.length === 0) continue;
      const teams = normalizeMatchTeams(cleanedTeams);
      const warnings = validateMatch(teams);
      nextMatches[rawM.matchNumber] = {
        matchNumber: rawM.matchNumber,
        mapName:
          String(rawM.mapName || store.room.maps[(rawM.matchNumber - 1) % store.room.maps.length] || 'Erangel').trim() ||
          'Erangel',
        teams,
        warnings,
        createdAt: new Date().toISOString(),
      };
      if (rawM.matchNumber > (store.totalMatches || 4)) {
        store.totalMatches = Math.min(20, rawM.matchNumber);
      }
    }
    if (Object.keys(nextMatches).length > 0) {
      store.matches = nextMatches;
      matchesCount = Object.keys(nextMatches).length;
    }
  }

  const summary = `${slotsCount} slot, ${matchesCount} maç alındı`;
  store.sheets.lastSyncedAt = new Date().toISOString();
  store.sheets.lastSyncDirection = 'pull';
  store.sheets.lastSyncSummary = summary;
  saveStore(store);

  return { slotsCount, matchesCount, summary };
}

async function fetchPublicCsvTab(spreadsheetId: string, tabName: string): Promise<{ ok: boolean; rows?: string[][]; privateDenied?: boolean }> {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;
  const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(12000) });
  const text = await resp.text();
  if (!resp.ok) return { ok: false };
  const lower = text.slice(0, 500).toLowerCase();
  if (lower.includes('<!doctype html') || lower.includes('<html') || resp.url.includes('accounts.google.com')) {
    return { ok: false, privateDenied: true };
  }
  return { ok: true, rows: parseCsv(text) };
}

function normHeader(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

export async function pullFromGoogleSheets(): Promise<{
  ok: boolean;
  error?: string;
  summary?: string;
  slotsCount?: number;
  matchesCount?: number;
}> {
  const store = loadStore();
  const { appsScriptUrl, spreadsheetId, syncSecret } = store.sheets;

  if (appsScriptUrl) {
    const validScript = validateAppsScriptUrl(appsScriptUrl);
    if (!validScript) {
      return { ok: false, error: 'Geçersiz Apps Script linki (https://script.google.com/... olmalı).' };
    }
    try {
      const target = new URL(validScript);
      target.searchParams.set('action', 'pull');
      target.searchParams.set('secret', syncSecret);
      const resp = await fetch(target.toString(), { redirect: 'follow', signal: AbortSignal.timeout(15000) });
      const text = await resp.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return {
          ok: false,
          error: 'Apps Script JSON döndürmedi. Web Uygulaması dağıtımında erişimi "Herkes" (Anyone) yapın.',
        };
      }
      const data = json as { ok?: boolean; error?: string } & SheetSyncPayload;
      if (!resp.ok || data.ok === false) {
        return { ok: false, error: data.error || `Apps Script hatası (${resp.status})` };
      }
      const applied = applySheetPayloadToStore(data);
      return { ok: true, ...applied };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Apps Script bağlantı hatası' };
    }
  }

  if (!spreadsheetId) {
    return { ok: false, error: 'Önce Google Sheets linkini kaydedin.' };
  }

  try {
    const [slotRes, scoreRes, roomRes] = await Promise.all([
      fetchPublicCsvTab(spreadsheetId, 'SLOTLAR'),
      fetchPublicCsvTab(spreadsheetId, 'SKORLAR'),
      fetchPublicCsvTab(spreadsheetId, 'ODA'),
    ]);

    if (slotRes.privateDenied || scoreRes.privateDenied || roomRes.privateDenied) {
      return {
        ok: false,
        error:
          'Tablo gizli görünüyor. Google Sheets sağ üst "Paylaş → Bağlantıya sahip olan herkes (Görüntüleyen)" seçin VEYA Apps Script linkini ekleyin.',
      };
    }

    const payload: SheetSyncPayload = {};

    if (slotRes.ok && slotRes.rows && slotRes.rows.length > 0) {
      const h0 = normHeader(slotRes.rows[0][0] ?? '');
      const h1 = normHeader(slotRes.rows[0][1] ?? '');
      if (h0.includes('slot') || h1.includes('takim') || h1.includes('team')) {
        const parsedSlots: Array<{ slotNumber?: number; teamName: string }> = [];
        for (let i = 1; i < slotRes.rows.length; i++) {
          const r = slotRes.rows[i];
          const num = Number((r[0] ?? '').replace(/[^\d]/g, ''));
          const name = (r[1] ?? '').trim();
          if (name) parsedSlots.push({ slotNumber: num || undefined, teamName: name });
        }
        if (parsedSlots.length > 0) payload.slots = parsedSlots;
      }
    }

    if (scoreRes.ok && scoreRes.rows && scoreRes.rows.length > 1) {
      const hdr = scoreRes.rows[0].map(normHeader);
      const isScoresTab = hdr.some((h) => h.includes('mac') || h.includes('match')) && hdr.some((h) => h.includes('takim') || h.includes('team'));
      if (isScoresTab) {
        const byMatch = new Map<number, { matchNumber: number; mapName?: string; teams: Array<{ rank?: number; teamName: string; kills?: number }> }>();
        for (let i = 1; i < scoreRes.rows.length; i++) {
          const r = scoreRes.rows[i];
          const matchNo = Number((r[0] ?? '').replace(/[^\d]/g, ''));
          const mapName = (r[1] ?? '').trim();
          const rank = Number((r[2] ?? '').replace(/[^\d]/g, ''));
          const teamName = (r[3] ?? '').trim();
          const kills = Number((r[4] ?? '').replace(/[^\d]/g, '')) || 0;
          if (!Number.isInteger(matchNo) || matchNo < 1 || matchNo > 20 || !teamName) continue;
          let rec = byMatch.get(matchNo);
          if (!rec) {
            rec = { matchNumber: matchNo, mapName: mapName || undefined, teams: [] };
            byMatch.set(matchNo, rec);
          }
          if (!rec.mapName && mapName) rec.mapName = mapName;
          rec.teams.push({ rank: rank || rec.teams.length + 1, teamName, kills });
        }
        if (byMatch.size > 0) {
          payload.matches = [...byMatch.values()];
        }
      }
    }

    if (roomRes.ok && roomRes.rows && roomRes.rows.length > 0) {
      const room: Partial<RoomConfig> = {};
      let looksLikeRoom = false;
      for (const r of roomRes.rows) {
        const k = normHeader(r[0] ?? '');
        const v = (r[1] ?? '').trim();
        if (!v) continue;
        if (k.includes('tarih') || k === 'date') { room.dateText = v; looksLikeRoom = true; }
        else if (k.includes('saat') || k === 'time') { room.startTime = v; looksLikeRoom = true; }
        else if (k.includes('sifre') || k === 'pass' || k === 'password') { room.password = v; looksLikeRoom = true; }
        else if (k.includes('bekleme') || k === 'wait') { room.waitMinutes = Number(v) || 6; looksLikeRoom = true; }
        else if (k.includes('harita') || k === 'maps') {
          room.maps = v.split(/[,;|\/-]+/).map((x) => x.trim()).filter(Boolean);
          looksLikeRoom = true;
        } else if (k.includes('oda id') || k === 'room id') { room.lastRoomId = v; looksLikeRoom = true; }
        else if (k.includes('mac sayisi')) {
          const n = Number(v);
          if (Number.isInteger(n) && n >= 1 && n <= 20) payload.totalMatches = n;
          looksLikeRoom = true;
        }
      }
      if (looksLikeRoom) payload.room = room;
    }

    if (!payload.slots && !payload.matches && !payload.room) {
      return {
        ok: false,
        error: 'Tabloda SLOTLAR, SKORLAR veya ODA sekmeleri bulunamadı. Sağdaki Apps Script kodunu ekleyip "Tabloyu Otomatik Kur" çalıştırın.',
      };
    }

    const applied = applySheetPayloadToStore(payload);
    return { ok: true, ...applied };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Sheets CSV okuma hatası' };
  }
}

export async function pushToGoogleSheets(): Promise<{
  ok: boolean;
  error?: string;
  summary?: string;
}> {
  const snap = getPublicSnapshot();
  const { appsScriptUrl, syncSecret, ownerEmail } = snap.store.sheets;
  if (!appsScriptUrl) {
    return {
      ok: false,
      error: 'Sheets içine yazmak için Apps Script Web App linkini kaydedin.',
    };
  }
  const validScript = validateAppsScriptUrl(appsScriptUrl);
  if (!validScript) {
    return { ok: false, error: 'Geçersiz Apps Script linki.' };
  }

  try {
    const body = {
      secret: syncSecret,
      ownerEmail,
      title: snap.store.title,
      season: snap.store.season,
      totalMatches: snap.store.totalMatches,
      slots: snap.store.slots,
      room: snap.store.room,
      matches: snap.store.matches,
      standings: snap.standings,
      teamsCount: snap.store.teams.length,
    };

    const resp = await fetch(validScript, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });

    const text = await resp.text();
    let json: { ok?: boolean; error?: string } | null = null;
    try {
      json = JSON.parse(text) as { ok?: boolean; error?: string };
    } catch {
      return {
        ok: false,
        error: 'Apps Script yanıtı okunamadı. Dağıtımda "Web Uygulaması → Herkes (Anyone)" iznini kontrol edin.',
      };
    }
    if (!resp.ok || json.ok === false) {
      return { ok: false, error: json.error || `Apps Script yazma hatası (${resp.status})` };
    }

    const store = loadStore();
    const summary = `${snap.standings.length} sıralama, ${snap.store.slots.length} slot yazıldı`;
    store.sheets.lastSyncedAt = new Date().toISOString();
    store.sheets.lastSyncDirection = 'push';
    store.sheets.lastSyncSummary = summary;
    saveStore(store);

    return { ok: true, summary };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Sheets yazma hatası' };
  }
}

export function scheduleAutoPushToSheets(): void {
  const store = loadStore();
  if (!store.sheets.autoSync || !store.sheets.appsScriptUrl) return;
  if (autoPushTimer) clearTimeout(autoPushTimer);
  autoPushTimer = setTimeout(() => {
    autoPushTimer = null;
    void pushToGoogleSheets().catch((err) => {
      console.warn('[Sheets AutoPush] Hata:', err instanceof Error ? err.message : err);
    });
  }, 1500);
}

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsvExport(tab: 'skorlar' | 'slotlar' | 'genel'): { filename: string; csv: string } {
  const snap = getPublicSnapshot();
  const rows: string[][] = [];
  let filename = 'SAT_Genel_Siralama.csv';

  if (tab === 'slotlar') {
    filename = 'SAT_Slotlar.csv';
    rows.push(['Slot', 'Takım Adı']);
    if (snap.store.slots.length > 0) {
      for (const s of snap.store.slots) rows.push([String(s.slotNumber), s.teamName]);
    } else {
      rows.push(['3', 'SAT ESPORTS'], ['4', 'NEVER'], ['5', 'HACK']);
    }
  } else if (tab === 'skorlar') {
    filename = 'SAT_Skorlar.csv';
    rows.push(['Maç', 'Harita', 'Sıra', 'Takım Adı', 'Kill', 'Sıra Puanı', 'Toplam Puan']);
    const matchNums = Object.keys(snap.store.matches).map(Number).sort((a, b) => a - b);
    if (matchNums.length > 0) {
      for (const mNo of matchNums) {
        const m = snap.store.matches[mNo];
        if (!m) continue;
        for (const t of m.teams) {
          rows.push([
            String(m.matchNumber),
            m.mapName,
            String(t.rank),
            t.teamName,
            String(t.kills),
            String(t.placementPoints),
            String(t.totalPoints),
          ]);
        }
      }
    } else {
      rows.push(['1', 'Erangel', '1', 'NEVER', '10', '15', '25'], ['1', 'Erangel', '2', 'HACK', '4', '12', '16']);
    }
  } else {
    rows.push(['Sıra', 'Takım Adı', 'WWCD', 'Kill Puanı', 'Sıra Puanı', 'Toplam Puan', 'Maç Sayısı']);
    for (const r of snap.standings) {
      rows.push([
        String(r.position),
        r.teamName,
        String(r.wwcd),
        String(r.killPoints),
        String(r.placementPoints),
        String(r.totalPoints),
        String(r.matchesPlayed),
      ]);
    }
  }

  const csv = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  return { filename, csv };
}

export function buildAppsScriptCode(siteOrigin: string): string {
  const store = loadStore();
  const webhookUrl = `${siteOrigin.replace(/\/+$/, '')}/api/sheets/webhook`;
  const ownerEmail = store.sheets.ownerEmail || 'satorganization27@gmail.com';
  const syncSecret = store.sheets.syncSecret;

  return `// =========================================================================
// Sat Organizasyon · SAT Scrim Studio — Google Sheets Çift Yönlü Entegrasyon
// Bağlı Hesap: ${ownerEmail}
// Web Reji:   ${siteOrigin}
// =========================================================================
const OWNER_EMAIL = ${JSON.stringify(ownerEmail)};
const WEBHOOK_URL = ${JSON.stringify(webhookUrl)};
const SYNC_SECRET = ${JSON.stringify(syncSecret)};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🦅 SAT Reji')
    .addItem('✨ Tabloyu Otomatik Kur (4 Sekme)', 'kurulumYap')
    .addSeparator()
    .addItem('🚀 Web Siteye & OBS\\'e Gönder', 'webSiteyeGonder')
    .addItem('📢 Discord LiveScore Yayınla', 'discordLiveScoreYayinla')
    .addItem('🏆 Discord Final Result Yayınla', 'discordResultYayinla')
    .addItem('📋 Discord Slot Yayınla', 'discordSlotYayinla')
    .addSeparator()
    .addItem('📥 Web Siteden Veriyi Çek', 'webSitedenCek')
    .addToUi();
}

function getOrCreateSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0 && headers && headers.length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange(1, 1, 1, headers.length)
      .setBackground('#e11d48')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function kurulumYap() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateSheet_(ss, 'GENEL SIRALAMA', ['Sıra', 'Takım Adı', 'WWCD', 'Kill Puanı', 'Sıra Puanı', 'Toplam Puan', 'Maç Sayısı']);
  getOrCreateSheet_(ss, 'SKORLAR', ['Maç', 'Harita', 'Sıra', 'Takım Adı', 'Kill', 'Sıra Puanı', 'Toplam Puan']);
  getOrCreateSheet_(ss, 'SLOTLAR', ['Slot', 'Takım Adı']);
  const oda = getOrCreateSheet_(ss, 'ODA', ['Ayar', 'Değer']);
  if (oda.getLastRow() <= 1) {
    oda.getRange(2, 1, 7, 2).setValues([
      ['Tarih', Utilities.formatDate(new Date(), 'Europe/Istanbul', 'dd.MM.yyyy')],
      ['Saat', '20:30'],
      ['Şifre', 'SAT'],
      ['Bekleme', '6'],
      ['Haritalar', 'Erangel, Miramar, Erangel, Miramar'],
      ['Oda ID', ''],
      ['Maç Sayısı', '4']
    ]);
  }
  SpreadsheetApp.getUi().alert('✅ SAT Reji sekmeleri (GENEL SIRALAMA, SKORLAR, SLOTLAR, ODA) hazırlandı!');
}

function readSheetData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const slots = [];
  const slotSh = ss.getSheetByName('SLOTLAR');
  if (slotSh && slotSh.getLastRow() > 1) {
    const vals = slotSh.getRange(2, 1, slotSh.getLastRow() - 1, 2).getValues();
    for (const r of vals) {
      const name = String(r[1] || '').trim();
      if (name) slots.push({ slotNumber: Number(r[0]) || undefined, teamName: name });
    }
  }

  const byMatch = {};
  const skorSh = ss.getSheetByName('SKORLAR');
  if (skorSh && skorSh.getLastRow() > 1) {
    const vals = skorSh.getRange(2, 1, skorSh.getLastRow() - 1, 5).getValues();
    for (const r of vals) {
      const mNo = Number(r[0]);
      const mapName = String(r[1] || '').trim();
      const rank = Number(r[2]);
      const teamName = String(r[3] || '').trim();
      const kills = Number(r[4]) || 0;
      if (!mNo || !teamName) continue;
      if (!byMatch[mNo]) byMatch[mNo] = { matchNumber: mNo, mapName: mapName || 'Erangel', teams: [] };
      byMatch[mNo].teams.push({ rank: rank || byMatch[mNo].teams.length + 1, teamName, kills });
    }
  }

  const room = {};
  let totalMatches = 4;
  const odaSh = ss.getSheetByName('ODA');
  if (odaSh && odaSh.getLastRow() > 1) {
    const vals = odaSh.getRange(2, 1, odaSh.getLastRow() - 1, 2).getValues();
    for (const r of vals) {
      const k = String(r[0] || '').trim().toLowerCase();
      const v = String(r[1] || '').trim();
      if (!v) continue;
      if (k.indexOf('tarih') !== -1) room.dateText = v;
      else if (k.indexOf('saat') !== -1) room.startTime = v;
      else if (k.indexOf('şifre') !== -1 || k.indexOf('sifre') !== -1) room.password = v;
      else if (k.indexOf('bekleme') !== -1) room.waitMinutes = Number(v) || 6;
      else if (k.indexOf('harita') !== -1) room.maps = v.split(',').map(function(x){ return x.trim(); }).filter(Boolean);
      else if (k.indexOf('oda id') !== -1) room.lastRoomId = v;
      else if (k.indexOf('maç sayısı') !== -1 || k.indexOf('mac sayisi') !== -1) totalMatches = Number(v) || 4;
    }
  }

  return {
    secret: SYNC_SECRET,
    ownerEmail: OWNER_EMAIL,
    totalMatches: totalMatches,
    slots: slots,
    matches: Object.keys(byMatch).map(function(k){ return byMatch[k]; }),
    room: room
  };
}

function sendToReji_(publishTemplate) {
  const payload = readSheetData_();
  if (publishTemplate) payload.publish = publishTemplate;
  const res = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  const data = JSON.parse(res.getContentText() || '{}');
  if (!data.ok) {
    SpreadsheetApp.getUi().alert('❌ Hata: ' + (data.error || res.getResponseCode()));
    return;
  }
  SpreadsheetApp.getUi().alert('✅ İşlem tamam: ' + (data.summary || 'Güncellendi') + (publishTemplate ? ' ve Discord\\'a yayınlandı!' : ''));
}

function webSiteyeGonder() { sendToReji_(null); }
function discordLiveScoreYayinla() { sendToReji_('livescore_purple'); }
function discordResultYayinla() { sendToReji_('result_red'); }
function discordSlotYayinla() { sendToReji_('slot_red'); }

function webSitedenCek() {
  const res = UrlFetchApp.fetch(WEBHOOK_URL + '?secret=' + encodeURIComponent(SYNC_SECRET), { muteHttpExceptions: true });
  const data = JSON.parse(res.getContentText() || '{}');
  if (!data.ok) {
    SpreadsheetApp.getUi().alert('❌ Hata: ' + (data.error || res.getResponseCode()));
    return;
  }
  writePayloadToSheets_(data);
  SpreadsheetApp.getUi().alert('✅ Web Reji verileri Google Sheets\\'e aktarıldı!');
}

function writePayloadToSheets_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (Array.isArray(data.standings)) {
    const sh = getOrCreateSheet_(ss, 'GENEL SIRALAMA', ['Sıra', 'Takım Adı', 'WWCD', 'Kill Puanı', 'Sıra Puanı', 'Toplam Puan', 'Maç Sayısı']);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 7).clearContent();
    if (data.standings.length > 0) {
      const rows = data.standings.map(function(r){
        return [r.position, r.teamName, r.wwcd, r.killPoints, r.placementPoints, r.totalPoints, r.matchesPlayed];
      });
      sh.getRange(2, 1, rows.length, 7).setValues(rows);
    }
  }
  if (Array.isArray(data.slots)) {
    const sh = getOrCreateSheet_(ss, 'SLOTLAR', ['Slot', 'Takım Adı']);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).clearContent();
    if (data.slots.length > 0) {
      const rows = data.slots.map(function(s){ return [s.slotNumber, s.teamName]; });
      sh.getRange(2, 1, rows.length, 2).setValues(rows);
    }
  }
  if (data.matches && typeof data.matches === 'object') {
    const sh = getOrCreateSheet_(ss, 'SKORLAR', ['Maç', 'Harita', 'Sıra', 'Takım Adı', 'Kill', 'Sıra Puanı', 'Toplam Puan']);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 7).clearContent();
    const rows = [];
    Object.keys(data.matches).sort(function(a,b){ return Number(a)-Number(b); }).forEach(function(k){
      const m = data.matches[k];
      if (!m || !Array.isArray(m.teams)) return;
      m.teams.forEach(function(t){
        rows.push([m.matchNumber, m.mapName, t.rank, t.teamName, t.kills, t.placementPoints, t.totalPoints]);
      });
    });
    if (rows.length > 0) sh.getRange(2, 1, rows.length, 7).setValues(rows);
  }
}

function doGet(e) {
  const sec = (e && e.parameter && e.parameter.secret) || '';
  if (sec !== SYNC_SECRET) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Yetkisiz secret' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  const data = readSheetData_();
  data.ok = true;
  delete data.secret;
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {}
  if (body.secret !== SYNC_SECRET) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Yetkisiz secret' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  writePayloadToSheets_(body);
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}
`;
}
