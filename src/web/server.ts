import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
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
  setOnStoreChanged,
  startDiscordBot,
  syncTeamLogoToDiscord,
} from '../bot/discord-bot.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const ASSETS_DIR = path.join(PROJECT_ROOT, 'assets');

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

function buildFullState() {
  const snap = getPublicSnapshot();
  return {
    ...snap,
    bot: getBotStatus(),
    updatedAt: new Date().toISOString(),
  };
}

function broadcastState() {
  const state = buildFullState();
  io.emit('state:update', state);
  return state;
}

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

app.get('/api/state', (_req: Request, res: Response) => {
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

app.get('/api/render/:template', async (req: Request, res: Response) => {
  const templateParam = String(req.params.template ?? 'livescore_purple') as TemplateType;
  const snap = getPublicSnapshot();
  const subtitleParam = typeof req.query.subtitle === 'string' ? req.query.subtitle : undefined;

  try {
    let png: Buffer;
    if (templateParam === 'slot_red' || templateParam === 'slot_red_v2') {
      png = await renderSlotListPng(snap.store.slots, {
        template: templateParam as SlotTemplateId,
        subtitle: subtitleParam || undefined,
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
      png = await renderStandingsPng(snap.standings, { template: tpl, subtitle: subtitleParam || undefined });
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      const safeName = templateParam.replace(/[^a-z0-9_-]/gi, '');
      res.setHeader('Content-Disposition', `attachment; filename="SAT_${safeName || 'table'}.png"`);
    }
    res.send(png);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Render hatası' });
  }
});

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

app.post('/api/reset', (_req: Request, res: Response) => {
  const store = loadStore();
  store.matches = {};
  store.slots = [];
  store.activeTemplate = 'livescore_purple';
  saveStore(store);
  res.json({ ok: true, state: broadcastState() });
});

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
