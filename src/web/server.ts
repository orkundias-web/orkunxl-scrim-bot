import 'dotenv/config';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { Server as SocketIOServer } from 'socket.io';
import { getDemoMatch } from '../core/demo-match.js';
import { normalizeMatchTeams, validateMatch } from '../core/scoring.js';
import {
  deleteTeam,
  getPublicSnapshot,
  loadStore,
  LOGOS_DIR,
  PROJECT_ROOT,
  saveStore,
  upsertTeam,
} from '../core/store.js';
import type { MatchRecord, TemplateType } from '../core/types.js';
import {
  renderSlotListPng,
  renderStandingsPng,
  type RenderImageFormat,
  type SlotTemplateId,
  type StandingsTemplateId,
} from '../render/table-renderer.js';
import {
  autoConfigureSatChannels,
  getBotStatus,
  importAllHistoricalLogos,
  importLogosFromChannel,
  listGuildChannelsAndRoles,
  publishRoomToDiscord,
  publishSlotToDiscord,
  publishStandingsToDiscord,
  refreshCommandGuideMessage,
  setOnStoreChanged,
  startDiscordBot,
  syncTeamLogoToDiscord,
} from '../bot/discord-bot.js';
import {
  applySheetPayloadToStore,
  buildAppsScriptCode,
  buildCsvExport,
  extractSpreadsheetId,
  isValidPublishTemplate,
  pullFromGoogleSheets,
  pushToGoogleSheets,
  scheduleAutoPushToSheets,
  validateAppsScriptUrl,
  type SheetSyncPayload,
} from '../core/sheets-sync.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const ASSETS_DIR = path.join(PROJECT_ROOT, 'assets');

const SESSION_COOKIE = 'sat_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const ADMIN_USER = (process.env.ADMIN_USER || 'orkunxl').trim();
const ADMIN_PASS = (process.env.ADMIN_PASS || '').trim();
const AUTH_SECRET = (process.env.AUTH_SECRET || randomBytes(32).toString('hex')).trim();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function signSessionToken(username: string): string {
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: Date.now() + SESSION_TTL_MS }),
    'utf8'
  ).toString('base64url');
  const sig = createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token?: string): { username: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = createHmac('sha256', AUTH_SECRET).update(payloadB64).digest('base64url');
  if (!safeEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return null;
    if (typeof parsed.u !== 'string' || !safeEqual(parsed.u.toLowerCase(), ADMIN_USER.toLowerCase())) return null;
    return { username: ADMIN_USER };
  } catch {
    return null;
  }
}

function getAuthenticatedUser(cookieHeader?: string): string | null {
  const cookies = parseCookies(cookieHeader);
  return verifySessionToken(cookies[SESSION_COOKIE])?.username ?? null;
}

function isHttpsRequest(req: Request): boolean {
  return (
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https')
  );
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const attrs = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttpsRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [`${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (isHttpsRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function getClientKey(req: Request): string {
  const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cfIp) return cfIp;
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0]?.trim();
  if (xff) return xff;
  return req.ip || 'unknown';
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = getAuthenticatedUser(req.headers.cookie);
  if (!user) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({ ok: false, error: 'Oturum gerekli. Lütfen giriş yapın.' });
    return;
  }
  next();
}

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, { cors: { origin: '*' } });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const okMime = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(
      (file.mimetype || '').toLowerCase()
    );
    const okExt = /\.(png|jpe?g|webp)$/i.test(file.originalname || '');
    cb(null, okMime || okExt);
  },
});

const asyncRoute =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      console.error('[API Error]', err);
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Sunucu hatası' });
      }
    });
  };

app.use(express.json({ limit: '5mb' }));
app.use(express.static(PUBLIC_DIR));
app.use('/assets', express.static(ASSETS_DIR));
app.use('/logos', express.static(LOGOS_DIR));

let lastStateUpdatedAt = new Date().toISOString();
const renderCache = new Map<string, { buf: Buffer; mime: string }>();

function buildFullState() {
  const snap = getPublicSnapshot();
  return {
    ...snap,
    bot: getBotStatus(),
    updatedAt: lastStateUpdatedAt,
  };
}

function broadcastState(skipSheetsAutoPush = false) {
  lastStateUpdatedAt = new Date().toISOString();
  renderCache.clear();
  const state = buildFullState();
  io.to('admin').emit('state:update', state);
  io.to('overlay').emit('overlay:update', {
    activeTemplate: state.store.activeTemplate,
    updatedAt: state.updatedAt,
  });
  if (!skipSheetsAutoPush) {
    scheduleAutoPushToSheets();
  }
  return state;
}

io.on('connection', (socket) => {
  socket.join('overlay');
  if (getAuthenticatedUser(socket.handshake.headers.cookie)) {
    socket.join('admin');
  }
});

function parseMatchNumber(raw: string | string[] | undefined): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1 || n > 20) return null;
  return n;
}

function parseQuickText(rawText: string): Array<{ rank: number; teamName: string; kills: number }> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: Array<{ rank: number; teamName: string; kills: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    // Only strip explicit rank prefixes like "#1 ", "1. ", "1) ", "1: ", "1- " (never "100 THIEVES")
    const line = lines[i].replace(/^(?:#\d+|\d{1,2}[\.\)\-:])\s*/, '').trim();
    if (!line) continue;
    // Match trailing kill number separated by space, tab, comma, dash or pipe
    const m = line.match(/^(.*?)[\s,;|\-]+(\d{1,3})\s*$/);
    let teamName = line;
    let kills = 0;
    if (m && m[1].trim()) {
      teamName = m[1].trim();
      kills = Number(m[2]) || 0;
    }
    parsed.push({ rank: parsed.length + 1, teamName, kills });
  }
  return parsed.slice(0, 25);
}

app.get('/api/auth/me', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const user = getAuthenticatedUser(req.headers.cookie);
  res.json({ ok: true, authenticated: Boolean(user), username: user || undefined });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const now = Date.now();
  for (const [k, v] of loginAttempts) {
    if (v.resetAt <= now) loginAttempts.delete(k);
  }
  const clientKey = getClientKey(req);
  const entry = loginAttempts.get(clientKey);
  if (entry && entry.resetAt > now && entry.count >= LOGIN_MAX_ATTEMPTS) {
    res.status(429).json({
      ok: false,
      error: 'Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.',
    });
    return;
  }

  if (!ADMIN_PASS) {
    res.status(503).json({
      ok: false,
      error: 'Sunucuda giriş şifresi yapılandırılmamış (.env ADMIN_PASS eksik).',
    });
    return;
  }

  const username = String(req.body?.username ?? '').trim();
  const password = String(req.body?.password ?? '');
  if (!safeEqual(username.toLowerCase(), ADMIN_USER.toLowerCase()) || !safeEqual(password, ADMIN_PASS)) {
    const nextCount = entry && entry.resetAt > now ? entry.count + 1 : 1;
    const resetAt = entry && entry.resetAt > now ? entry.resetAt : now + LOGIN_WINDOW_MS;
    loginAttempts.set(clientKey, { count: nextCount, resetAt });
    res.status(401).json({ ok: false, error: 'Kullanıcı adı veya şifre hatalı.' });
    return;
  }

  loginAttempts.delete(clientKey);
  const token = signSessionToken(ADMIN_USER);
  setSessionCookie(req, res, token);
  res.json({ ok: true, username: ADMIN_USER });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/overlay/state', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const snap = getPublicSnapshot();
  res.json({
    ok: true,
    activeTemplate: snap.store.activeTemplate,
    updatedAt: lastStateUpdatedAt,
  });
});

app.get('/api/sheets/webhook', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const store = loadStore();
  const secret = String(req.headers['x-sheets-secret'] ?? req.query.secret ?? '').trim();
  if (!secret || !safeEqual(secret, store.sheets.syncSecret)) {
    res.status(401).json({ ok: false, error: 'Geçersiz webhook anahtarı (secret).' });
    return;
  }
  const snap = getPublicSnapshot();
  res.json({
    ok: true,
    title: snap.store.title,
    season: snap.store.season,
    totalMatches: snap.store.totalMatches,
    slots: snap.store.slots,
    room: snap.store.room,
    matches: snap.store.matches,
    standings: snap.standings,
  });
});

app.post(
  '/api/sheets/webhook',
  asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const store = loadStore();
    const secret = String(req.headers['x-sheets-secret'] ?? req.body?.secret ?? '').trim();
    if (!secret || !safeEqual(secret, store.sheets.syncSecret)) {
      res.status(401).json({ ok: false, error: 'Geçersiz webhook anahtarı (secret).' });
      return;
    }

    const applied = applySheetPayloadToStore((req.body ?? {}) as SheetSyncPayload);
    const state = broadcastState(true);

    let published: unknown = null;
    const pub = req.body?.publish;
    if (isValidPublishTemplate(pub)) {
      published =
        pub === 'slot_red' || pub === 'slot_red_v2'
          ? await publishSlotToDiscord(pub)
          : await publishStandingsToDiscord(pub);
    }

    res.json({ ok: true, ...applied, published, updatedAt: state.updatedAt });
  })
);

app.get('/api/render/:template', async (req: Request, res: Response) => {
  const templateParam = String(req.params.template ?? 'livescore_purple') as TemplateType;
  const snap = getPublicSnapshot();
  const subtitleParam = typeof req.query.subtitle === 'string' ? req.query.subtitle : undefined;
  const rawFmt = String(req.query.format ?? 'png').toLowerCase();
  const format: RenderImageFormat =
    req.query.download === '1'
      ? 'png'
      : rawFmt === 'webp' || rawFmt === 'jpeg'
        ? rawFmt
        : 'png';
  const cacheKey = `${templateParam}:${format}:${lastStateUpdatedAt}:${subtitleParam || ''}`;

  try {
    let cached = renderCache.get(cacheKey);
    if (!cached) {
      let buf: Buffer;
      if (templateParam === 'slot_red' || templateParam === 'slot_red_v2') {
        buf = await renderSlotListPng(snap.store.slots, {
          template: templateParam as SlotTemplateId,
          subtitle: subtitleParam || undefined,
          format,
        });
      } else {
        const validStandings: StandingsTemplateId[] = [
          'livescore_purple',
          'livescore_turquoise',
          'result_red',
          'result_red_v2',
        ];
        const tpl = validStandings.includes(templateParam as StandingsTemplateId)
          ? (templateParam as StandingsTemplateId)
          : 'livescore_purple';
        buf = await renderStandingsPng(snap.standings, {
          template: tpl,
          subtitle: subtitleParam || undefined,
          format,
        });
      }
      const mime = format === 'webp' ? 'image/webp' : format === 'jpeg' ? 'image/jpeg' : 'image/png';
      if (renderCache.size >= 24) renderCache.clear();
      cached = { buf, mime };
      renderCache.set(cacheKey, cached);
    }

    res.setHeader('Content-Type', cached.mime);
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      const safeName = templateParam.replace(/[^a-z0-9_-]/gi, '');
      res.setHeader('Content-Disposition', `attachment; filename="SAT_${safeName || 'table'}.png"`);
    }
    res.send(cached.buf);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Render hatası' });
  }
});

app.use('/api', requireAuth);

app.get('/api/state', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(buildFullState());
});

app.patch('/api/session', (req: Request, res: Response) => {
  const store = loadStore();
  const { title, season, totalMatches, activeTemplate, channels } = req.body ?? {};
  if (typeof title === 'string' && title.trim()) store.title = title.trim();
  if (typeof season === 'string' && season.trim()) store.season = season.trim();
  if (totalMatches !== undefined) {
    const n = Number(totalMatches);
    if (Number.isInteger(n) && n >= 1 && n <= 20) store.totalMatches = n;
  }
  if (typeof activeTemplate === 'string' && activeTemplate.trim()) {
    store.activeTemplate = activeTemplate.trim() as TemplateType;
  }
  if (channels && typeof channels === 'object') {
    store.channels = { ...store.channels, ...channels };
  }
  saveStore(store);
  res.json({ ok: true, state: broadcastState() });
});

app.post('/api/teams', upload.single('logo'), (req: Request, res: Response) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) {
    res.status(400).json({ ok: false, error: 'Takım adı zorunludur.' });
    return;
  }
  const ext = req.file?.originalname ? path.extname(req.file.originalname) : '.png';
  const team = upsertTeam(name, req.file?.buffer, ext);
  if (team.logoFile) {
    void syncTeamLogoToDiscord(team.name, path.join(LOGOS_DIR, team.logoFile));
  }
  res.json({ ok: true, team, state: broadcastState() });
});

app.post('/api/teams/bulk', upload.array('logos', 40), (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    res.status(400).json({ ok: false, error: 'En az 1 geçerli resim dosyası (PNG/JPG/WEBP) seçin.' });
    return;
  }
  const added: string[] = [];
  for (const f of files) {
    const ext = path.extname(f.originalname || '.png') || '.png';
    const teamName = path.basename(f.originalname || 'TAKIM', ext).trim();
    if (!teamName) continue;
    const team = upsertTeam(teamName, f.buffer, ext, true);
    if (team.logoFile) {
      void syncTeamLogoToDiscord(team.name, path.join(LOGOS_DIR, team.logoFile));
    }
    added.push(teamName);
  }
  const store = loadStore();
  store.teams.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  saveStore(store);
  res.json({ ok: true, count: added.length, teams: added, state: broadcastState() });
});

app.post(
  '/api/discord/import-logos',
  asyncRoute(async (req: Request, res: Response) => {
    const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : undefined;
    const result = await importLogosFromChannel(channelId || undefined, 300);
    if (result.ok) broadcastState();
    res.status(result.ok ? 200 : 400).json(result);
  })
);

app.delete('/api/teams/:id', (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const removed = deleteTeam(id);
  if (!removed) {
    res.status(404).json({ ok: false, error: 'Takım bulunamadı.' });
    return;
  }
  res.json({ ok: true, state: broadcastState() });
});

app.put('/api/slots', (req: Request, res: Response) => {
  const store = loadStore();
  const rawSlots = req.body?.slots;
  if (!Array.isArray(rawSlots)) {
    res.status(400).json({ ok: false, error: 'slots dizisi gerekli.' });
    return;
  }
  store.slots = rawSlots
    .filter((s): s is { slotNumber: unknown; teamName: unknown } => Boolean(s && typeof s === 'object'))
    .map((s) => ({
      slotNumber: Number(s.slotNumber),
      teamName: String(s.teamName ?? '').trim(),
    }))
    .filter((s) => Number.isInteger(s.slotNumber) && s.slotNumber >= 2 && s.slotNumber <= 25 && s.teamName.length > 0)
    .sort((a, b) => a.slotNumber - b.slotNumber);
  saveStore(store);
  res.json({ ok: true, state: broadcastState() });
});

app.put('/api/room', (req: Request, res: Response) => {
  const store = loadStore();
  const { password, waitMinutes, startTime, dateText, maps, lastRoomId } = req.body ?? {};
  if (typeof password === 'string') store.room.password = password.trim() || 'SAT';
  if (Number.isFinite(Number(waitMinutes))) store.room.waitMinutes = Number(waitMinutes);
  if (typeof startTime === 'string' && startTime.trim()) store.room.startTime = startTime.trim();
  if (typeof dateText === 'string' && dateText.trim()) store.room.dateText = dateText.trim();
  if (Array.isArray(maps) && maps.length >= 4) {
    store.room.maps = [
      String(maps[0] || 'Erangel'),
      String(maps[1] || 'Miramar'),
      String(maps[2] || 'Erangel'),
      String(maps[3] || 'Miramar'),
    ];
  }
  if (typeof lastRoomId === 'string') store.room.lastRoomId = lastRoomId.trim();
  saveStore(store);
  res.json({ ok: true, state: broadcastState() });
});

app.post('/api/matches/:matchNumber/demo', (req: Request, res: Response) => {
  const matchNumber = parseMatchNumber(req.params.matchNumber);
  if (!matchNumber) {
    res.status(400).json({ ok: false, error: 'Geçersiz maç numarası (1-20).' });
    return;
  }
  const store = loadStore();
  const demo = getDemoMatch(matchNumber);
  const teams = normalizeMatchTeams(demo.teams);
  const match: MatchRecord = { ...demo, matchNumber, teams };
  store.matches[matchNumber] = match;
  if (matchNumber > (store.totalMatches || 4)) store.totalMatches = Math.min(20, matchNumber);
  const totalMatches = store.totalMatches || 4;
  if (Object.keys(store.matches).length >= totalMatches && !store.activeTemplate.startsWith('result_')) {
    store.activeTemplate = 'result_red';
  }
  saveStore(store);
  res.json({ ok: true, match, warnings: validateMatch(teams), state: broadcastState() });
});

app.post('/api/matches/:matchNumber/quick-parse', (req: Request, res: Response) => {
  const matchNumber = parseMatchNumber(req.params.matchNumber);
  if (!matchNumber) {
    res.status(400).json({ ok: false, error: 'Geçersiz maç numarası.' });
    return;
  }
  const rawText = String(req.body?.text ?? '');
  const mapName = String(req.body?.mapName ?? '').trim();
  const rows = parseQuickText(rawText);
  if (rows.length === 0) {
    res.status(400).json({ ok: false, error: 'En az 1 takım satırı girin (Örn: NEVER 10).' });
    return;
  }
  const store = loadStore();
  const teams = normalizeMatchTeams(rows);
  const warnings = validateMatch(teams);
  const match: MatchRecord = {
    matchNumber,
    mapName: mapName || store.room.maps[(matchNumber - 1) % store.room.maps.length] || 'Erangel',
    teams,
    warnings,
    createdAt: new Date().toISOString(),
  };
  store.matches[matchNumber] = match;
  if (matchNumber > (store.totalMatches || 4)) store.totalMatches = Math.min(20, matchNumber);
  const totalMatches = store.totalMatches || 4;
  if (Object.keys(store.matches).length >= totalMatches && !store.activeTemplate.startsWith('result_')) {
    store.activeTemplate = 'result_red';
  }
  saveStore(store);
  res.json({ ok: true, match, warnings, state: broadcastState() });
});

app.put('/api/matches/:matchNumber', (req: Request, res: Response) => {
  const matchNumber = parseMatchNumber(req.params.matchNumber);
  if (!matchNumber) {
    res.status(400).json({ ok: false, error: 'Geçersiz maç numarası.' });
    return;
  }
  const rawTeams = req.body?.teams;
  if (!Array.isArray(rawTeams)) {
    res.status(400).json({ ok: false, error: 'teams dizisi gerekli.' });
    return;
  }
  const store = loadStore();
  const cleaned = rawTeams
    .filter((t) => String(t?.teamName ?? '').trim().length > 0)
    .map((t, idx) => ({
      rank: Number(t.rank) > 0 ? Number(t.rank) : idx + 1,
      teamName: String(t.teamName).trim(),
      kills: Math.max(0, Number(t.kills) || 0),
    }));

  const teams = normalizeMatchTeams(cleaned);
  const warnings = validateMatch(teams);
  const match: MatchRecord = {
    matchNumber,
    mapName: String(req.body?.mapName || store.room.maps[(matchNumber - 1) % store.room.maps.length] || 'Erangel'),
    teams,
    warnings,
    createdAt: new Date().toISOString(),
  };
  store.matches[matchNumber] = match;
  if (matchNumber > (store.totalMatches || 4)) store.totalMatches = Math.min(20, matchNumber);
  const totalMatches = store.totalMatches || 4;
  if (Object.keys(store.matches).length >= totalMatches && !store.activeTemplate.startsWith('result_')) {
    store.activeTemplate = 'result_red';
  }
  saveStore(store);
  res.json({ ok: true, match, warnings, state: broadcastState() });
});

// Render endpoint moved above requireAuth so OBS Overlay stays password-free.

app.get('/api/discord/channels', asyncRoute(async (_req: Request, res: Response) => {
  const data = await listGuildChannelsAndRoles();
  res.json({ ok: true, ...data });
}));

app.post('/api/discord/auto-configure', asyncRoute(async (_req: Request, res: Response) => {
  const result = await autoConfigureSatChannels();
  if (result.ok) broadcastState();
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/discord/import-all-logos', asyncRoute(async (_req: Request, res: Response) => {
  const result = await importAllHistoricalLogos(300, true);
  if (result.ok) broadcastState();
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/discord/publish-standings', asyncRoute(async (req: Request, res: Response) => {
  const tpl = req.body?.template as StandingsTemplateId | undefined;
  const chId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : undefined;
  const result = await publishStandingsToDiscord(tpl, chId || undefined);
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/discord/publish-slot', asyncRoute(async (req: Request, res: Response) => {
  const tpl = (req.body?.template as SlotTemplateId | undefined) ?? 'slot_red';
  const chId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : undefined;
  const result = await publishSlotToDiscord(tpl, chId || undefined);
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/discord/publish-room', asyncRoute(async (req: Request, res: Response) => {
  const matchNumber = Number(req.body?.matchNumber) || 1;
  const roomId = String(req.body?.roomId ?? '').trim();
  const chId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : undefined;
  if (!roomId) {
    res.status(400).json({ ok: false, error: 'Oda ID giriniz.' });
    return;
  }
  const result = await publishRoomToDiscord(matchNumber, roomId, chId || undefined);
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/discord/refresh-guides', asyncRoute(async (_req: Request, res: Response) => {
  const result = await refreshCommandGuideMessage();
  res.status(result.ok ? 200 : 400).json(result);
}));

app.put('/api/sheets/config', (req: Request, res: Response) => {
  const store = loadStore();
  const body = req.body ?? {};
  const ownerEmail =
    typeof body.ownerEmail === 'string' && body.ownerEmail.trim()
      ? body.ownerEmail.trim()
      : store.sheets.ownerEmail || 'satorganization27@gmail.com';
  const rawSheetUrl = typeof body.spreadsheetUrl === 'string' ? body.spreadsheetUrl.trim() : '';
  const rawScriptUrl = typeof body.appsScriptUrl === 'string' ? body.appsScriptUrl.trim() : '';

  let spreadsheetId = '';
  if (rawSheetUrl) {
    const id = extractSpreadsheetId(rawSheetUrl);
    if (!id) {
      res.status(400).json({
        ok: false,
        error: 'Geçerli bir Google Sheets linki girin (https://docs.google.com/spreadsheets/d/...).',
      });
      return;
    }
    spreadsheetId = id;
  }

  let appsScriptUrl = '';
  if (rawScriptUrl) {
    const valid = validateAppsScriptUrl(rawScriptUrl);
    if (!valid) {
      res.status(400).json({
        ok: false,
        error: 'Geçerli bir Apps Script linki girin (https://script.google.com/...).',
      });
      return;
    }
    appsScriptUrl = valid;
  }

  store.sheets.ownerEmail = ownerEmail;
  store.sheets.spreadsheetUrl = rawSheetUrl;
  store.sheets.spreadsheetId = spreadsheetId;
  store.sheets.appsScriptUrl = appsScriptUrl;
  if (typeof body.autoSync === 'boolean') {
    store.sheets.autoSync = body.autoSync;
  }
  if (body.regenerateSecret === true) {
    store.sheets.syncSecret = randomBytes(20).toString('hex');
  }
  saveStore(store);
  res.json({ ok: true, state: broadcastState(true) });
});

app.post(
  '/api/sheets/pull',
  asyncRoute(async (_req: Request, res: Response) => {
    const result = await pullFromGoogleSheets();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    const state = broadcastState(true);
    res.json({ ...result, state });
  })
);

app.post(
  '/api/sheets/push',
  asyncRoute(async (_req: Request, res: Response) => {
    const result = await pushToGoogleSheets();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json({ ...result, state: buildFullState() });
  })
);

app.get('/api/sheets/apps-script', (req: Request, res: Response) => {
  const store = loadStore();
  const xfHost = String(req.headers['x-forwarded-host'] || '').split(',')[0]?.trim();
  const host = xfHost || String(req.headers.host || '');
  const origin =
    host && !host.includes('localhost') && !host.includes('127.0.0.1') && !host.includes('trycloudflare.com')
      ? `https://${host}`
      : 'https://orkunxl.proje1.workers.dev';
  const code = buildAppsScriptCode(origin);
  res.json({
    ok: true,
    code,
    ownerEmail: store.sheets.ownerEmail,
    webhookUrl: `${origin}/api/sheets/webhook`,
    syncSecret: store.sheets.syncSecret,
  });
});

app.get('/api/sheets/export-csv', (req: Request, res: Response) => {
  const rawTab = String(req.query.tab ?? 'genel').toLowerCase();
  const tab = rawTab === 'skorlar' || rawTab === 'slotlar' ? rawTab : 'genel';
  const { filename, csv } = buildCsvExport(tab);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

app.patch('/api/antiscam', (req: Request, res: Response) => {
  const store = loadStore();
  const b = req.body ?? {};
  if (typeof b.enabled === 'boolean') store.antiScam.enabled = b.enabled;
  if (typeof b.blockInvites === 'boolean') store.antiScam.blockInvites = b.blockInvites;
  if (typeof b.blockFourImageScam === 'boolean') store.antiScam.blockFourImageScam = b.blockFourImageScam;
  if (typeof b.blockCrossChannelBurst === 'boolean') store.antiScam.blockCrossChannelBurst = b.blockCrossChannelBurst;
  if (typeof b.logChannelId === 'string') store.antiScam.logChannelId = b.logChannelId.trim() || undefined;
  if (Number.isInteger(Number(b.timeoutMinutes))) {
    store.antiScam.timeoutMinutes = Math.max(10, Math.min(40320, Number(b.timeoutMinutes)));
  }
  saveStore(store);
  res.json({ ok: true, state: broadcastState(true) });
});

app.patch('/api/antinuke', (req: Request, res: Response) => {
  const store = loadStore();
  const cfg = store.antiNuke;
  const b = req.body ?? {};
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };

  if (typeof b.enabled === 'boolean') cfg.enabled = b.enabled;
  if (typeof b.allowOrganizerVoiceChannels === 'boolean') cfg.allowOrganizerVoiceChannels = b.allowOrganizerVoiceChannels;
  if (typeof b.blockUnauthorizedBots === 'boolean') cfg.blockUnauthorizedBots = b.blockUnauthorizedBots;
  if (typeof b.blockUnauthorizedWebhooks === 'boolean') cfg.blockUnauthorizedWebhooks = b.blockUnauthorizedWebhooks;
  if (typeof b.logChannelId === 'string') cfg.logChannelId = b.logChannelId.trim() || undefined;
  if (b.maxBansPerMinute !== undefined) cfg.maxBansPerMinute = clamp(b.maxBansPerMinute, 1, 20, cfg.maxBansPerMinute);
  if (b.maxKicksPerMinute !== undefined) cfg.maxKicksPerMinute = clamp(b.maxKicksPerMinute, 1, 20, cfg.maxKicksPerMinute);
  if (b.maxTextChannelDeletesPerMinute !== undefined) {
    cfg.maxTextChannelDeletesPerMinute = clamp(b.maxTextChannelDeletesPerMinute, 1, 20, cfg.maxTextChannelDeletesPerMinute);
  }
  if (b.maxVoiceChannelDeletesPerMinute !== undefined) {
    cfg.maxVoiceChannelDeletesPerMinute = clamp(b.maxVoiceChannelDeletesPerMinute, 1, 30, cfg.maxVoiceChannelDeletesPerMinute);
  }
  if (b.maxRoleDeletesPerMinute !== undefined) {
    cfg.maxRoleDeletesPerMinute = clamp(b.maxRoleDeletesPerMinute, 1, 20, cfg.maxRoleDeletesPerMinute);
  }
  if (b.punishment === 'strip_and_timeout' || b.punishment === 'strip_only' || b.punishment === 'kick') {
    cfg.punishment = b.punishment;
  }
  if (Array.isArray(b.whitelistUserIds)) {
    cfg.whitelistUserIds = [...new Set<string>(
      b.whitelistUserIds
        .map((x: unknown) => String(x).replace(/[<@!>\s]/g, ''))
        .filter((id: string) => /^\d{17,21}$/.test(id))
    )];
  }
  saveStore(store);
  res.json({ ok: true, state: broadcastState(true) });
});

app.post('/api/reset', (_req: Request, res: Response) => {
  const store = loadStore();
  store.matches = {};
  store.slots = [];
  store.activeTemplate = 'livescore_purple';
  saveStore(store);
  res.json({ ok: true, state: broadcastState() });
});

if (!ADMIN_PASS) {
  console.warn('[AUTH] UYARI: .env icinde ADMIN_PASS tanimli degil, giris kapali.');
}

loadStore();
setOnStoreChanged(() => broadcastState());
startDiscordBot()
  .then(() => {
    setTimeout(() => broadcastState(), 2500);
  })
  .catch(() => undefined);

server.listen(PORT, () => {
  console.log(`[SAT Hızlı Reji] Hazır: http://localhost:${PORT}`);
  console.log(`[SAT OBS Overlay] Hazır: http://localhost:${PORT}/overlay.html`);
});
