import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionsBitField,
  type Message,
  type SendableChannels,
} from 'discord.js';
import {
  DATA_DIR,
  getPublicSnapshot,
  loadStore,
  LOGOS_DIR,
  PROJECT_ROOT,
  saveStore,
  type ScrimStoreData,
  upsertTeam,
} from '../core/store.js';
import {
  renderSlotListPng,
  renderStandingsPng,
  type SlotTemplateId,
  type StandingsTemplateId,
} from '../render/table-renderer.js';
import { pullFromGoogleSheets } from '../core/sheets-sync.js';
import { registerAntiNukeGuard } from './anti-nuke.js';

export interface BotStatus {
  state: 'disabled' | 'connecting' | 'ready' | 'error';
  tag?: string;
  guildCount: number;
  guildName?: string;
  error?: string;
}

const BARS_DIR = path.join(PROJECT_ROOT, 'assets', 'bars');
const BOT_AVATAR_PATH = path.join(PROJECT_ROOT, 'assets', 'bot-avatar-red.png');
const BOT_AVATAR_HASH_FILE = path.join(DATA_DIR, '.bot_avatar_hash');

let client: Client | null = null;
let status: BotStatus = { state: 'disabled', guildCount: 0 };
let onStoreChangedCb: (() => void) | null = null;

export function setOnStoreChanged(cb: () => void): void {
  onStoreChangedCb = cb;
}

function notifyStoreChanged(): void {
  try {
    onStoreChangedCb?.();
  } catch {
    // ignore callback errors
  }
}

export function getBotStatus(): BotStatus {
  if (client && status.state === 'ready') {
    const firstGuild = client.guilds.cache.first();
    return {
      ...status,
      tag: client.user?.tag ?? status.tag,
      guildCount: client.guilds.cache.size,
      guildName: firstGuild?.name,
    };
  }
  return { ...status };
}

function getBarAttachment(barFile: string): AttachmentBuilder | undefined {
  const p = path.join(BARS_DIR, barFile);
  return fs.existsSync(p) ? new AttachmentBuilder(p, { name: barFile }) : undefined;
}

function diagnoseMissingChannel(label: string, targetId?: string): string {
  const live = getBotStatus();
  if (!client || live.state !== 'ready') {
    return 'Sat Organizasyon henüz Discord ağında hazır değil.';
  }
  if (live.guildCount === 0) {
    return "Sat Organizasyon Discord'a bağlı ama henüz SAT Organization sunucusunun içinde değil! ErensiBOT bot korumasını geçici kapatıp botu sunucuya ekleyin.";
  }
  if (!targetId) {
    return `${label} kanalı seçili değil! '⚙️ Bot Kurulumu' sekmesinden '🪄 SAT Kanallarını Otomatik Bul & Bağla' tuşuna basın.`;
  }
  return `${label} kanalına (${targetId}) erişilemedi. Botun kanalı görme/yazma izni olduğundan emin olun.`;
}

async function resolveSendableChannel(channelId?: string): Promise<SendableChannels | null> {
  if (!client || status.state !== 'ready' || !channelId) return null;
  try {
    const ch = await client.channels.fetch(channelId);
    if (ch && ch.isTextBased() && 'send' in ch) {
      return ch as SendableChannels;
    }
  } catch {
    return null;
  }
  return null;
}

function buildHelpEmbed(page: 'genel' | 'scrim' | 'yonetim'): EmbedBuilder {
  const store = loadStore();
  if (page === 'scrim') {
    return new EmbedBuilder()
      .setColor(0xd92626)
      .setTitle('🏆 Sat Organizasyon — Scrim & Tablo Komutları (!!)')
      .setDescription(
        [
          '**Komutsuz Logo Yükleme:** `#logo-yükleme` kanalına **Takım Adı** yazıp logo görseli ekleyin → otomatik kaydedilir.',
          '`!!logo-tara [#kanal]` — Eski logo kanalındaki tüm geçmiş logoları tek seferde içe aktarır',
          '`!!temizle` — Aktif scrim slot ve maç verilerini sıfırlar (logolar korunur)',
          '`!!tikbelirle <emoji>` — Check-in emojisini ayarlar (şu an: ' + store.channels.checkinEmoji + ')',
          '`!!pass #kanal [@rol]` — Emoji atan takımları slot listesine alır + rol verir',
          '`!!slot` / `!!slot2` — Kırmızı Slot PNG üretip `#scrim-slot` kanalına atar',
          '`!!livescore` / `!!livescore2` — Mor/Turkuaz LiveScore PNG + `WİN` mesajını `#scrim-livescore` kanalına atar',
          '`!!result` / `!!result2` — Kırmızı Final Result PNG + İlk 3 mesajını `#scrim-result` kanalına atar',
          '`!!odaşifre <şifre>` — Oda şifresini günceller',
          '`!!oda <maç_no> <oda_id> [#kanal]` — Oda bilgilerini renkli çubukla dağıtır',
          '`!!sheets` — Bağlı Google Sheets tablosundan verileri çeker ve linki gösterir',
        ].join('\n')
      )
      .setFooter({ text: 'Sat Organizasyon' });
  }
  if (page === 'yonetim') {
    return new EmbedBuilder()
      .setColor(0x8b3dff)
      .setTitle('🛡️ Sat Organizasyon — Kurulum & Yönetim (!!)')
      .setDescription(
        [
          '`!!kanal-ayarla <slot|livescore|result|pass|logo|komut|slotgiris> #kanal` — Hedef kanalları bağlar',
          '`!!logo-tara [#kanal]` — Eski `#丨logo-yükleme` kanalındaki tüm logoları çeker',
          '`!!rol-ayarla @ID PASS` — Oda bilgisi rolünü ayarlar',
          '`!!rolal @rol` — Belirtilen rolü tüm üyelerden toplu alır',
          '`!!kilitle` / `!!kilitaç` — Bulunulan kanalı `@everyone` için kilitler / açar',
          '`!!antiscam [aç|kapat|durum]` — Reklam/dolandırıcılık korumasını yönetir',
          '`!!guard [aç|kapat|ekle @üye|çıkar @üye]` — Scrim uyumlu Anti-Nuke korumasını yönetir',
          '`!!yardım` — Bu interaktif yardım menüsünü açar',
        ].join('\n')
      )
      .setFooter({ text: 'Sat Organizasyon' });
  }
  return new EmbedBuilder()
    .setColor(0xd92626)
    .setTitle('🦅 Sat Organizasyon — Hızlı Yardım (!!)')
    .setDescription(
      [
        'Tüm bot komutları **`!!`** ile başlar. **Web Reji**, **OBS Overlay** ve opsiyonel **Google Sheets** ile tam senkron çalışır.',
        '',
        `**Kayıtlı Takım / Logo:** ${store.teams.length}`,
        `**Aktif Slot:** ${store.slots.length} | **Girilen Maç:** ${Object.keys(store.matches).length}/${store.totalMatches || 4}`,
        '',
        'Aşağıdaki butonlardan komut kategorisini seçin:',
      ].join('\n')
    )
    .setFooter({ text: 'Sat Organizasyon' });
}

function buildHelpButtons(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('sat_help:genel').setLabel('Genel').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('sat_help:scrim').setLabel('Scrim & Tablo').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('sat_help:yonetim').setLabel('Yönetim').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('sat_help:kapat').setLabel('Kapat').setStyle(ButtonStyle.Secondary)
  );
}

export async function publishSlotToDiscord(
  template: SlotTemplateId = 'slot_red',
  overrideChannelId?: string
): Promise<{ ok: boolean; error?: string; channelName?: string }> {
  const store = loadStore();
  const targetId = overrideChannelId ?? store.channels.slotChannelId;
  const channel = await resolveSendableChannel(targetId);
  if (!channel) {
    return { ok: false, error: diagnoseMissingChannel('Slot', targetId) };
  }

  const png = await renderSlotListPng(store.slots, { template });
  const extraSlots = store.slots
    .filter((s) => s.slotNumber < 3 || s.slotNumber > 22)
    .sort((a, b) => a.slotNumber - b.slotNumber)
    .map((s) => `**SLOT ${s.slotNumber}:** ${s.teamName}`);

  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';
  const mapsText = store.room.maps.map((m) => m.toUpperCase()).join(' - ');

  const lines = [
    `📅 **Tarih:** ${store.room.dateText} | ⏰ **Saat:** ${store.room.startTime} TR`,
    `🗺️ **Haritalar:** ${mapsText}`,
    `🔔 Tüm ekiplerin maçtan en geç 10 dk önce ses odalarında hazır bulunması rica olunur. ${roleMention}`,
  ];
  if (extraSlots.length > 0) {
    lines.push('', ...extraSlots);
  }

  const files = [new AttachmentBuilder(png, { name: 'SAT_Slot.png' })];

  await channel.send({ content: lines.join('\n'), files });
  return { ok: true, channelName: 'name' in channel ? String(channel.name) : targetId };
}

export async function publishStandingsToDiscord(
  templateOverride?: StandingsTemplateId,
  overrideChannelId?: string
): Promise<{ ok: boolean; error?: string; channelName?: string; templateUsed?: StandingsTemplateId }> {
  const snap = getPublicSnapshot();
  const { store, standings, matchCount, recommendedTemplate, recommendedSubtitle } = snap;
  if (standings.length === 0) {
    return { ok: false, error: 'Henüz girilmiş maç verisi yok.' };
  }

  const template: StandingsTemplateId =
    templateOverride ??
    (recommendedTemplate === 'slot_red' || recommendedTemplate === 'slot_red_v2'
      ? 'livescore_purple'
      : recommendedTemplate);

  const isResult = template === 'result_red' || template === 'result_red_v2';
  const targetId =
    overrideChannelId ?? (isResult ? store.channels.resultChannelId : store.channels.livescoreChannelId);

  const channel = await resolveSendableChannel(targetId);
  if (!channel) {
    return {
      ok: false,
      error: diagnoseMissingChannel(isResult ? 'Result' : 'LiveScore', targetId),
    };
  }

  const png = await renderStandingsPng(standings, { template });
  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';

  const extraTop = standings
    .slice(18, 25)
    .map((t) => `#${t.position} **${t.teamName}** (${t.totalPoints}P)`)
    .join(' · ');

  let content = '';

  if (isResult) {
    const top3 = standings.slice(0, 3);
    const medals = ['🥇 1.', '🥈 2.', '🥉 3.'];
    const topLines = top3.map((t, idx) => `${medals[idx]} **${t.teamName}** — \`${t.totalPoints} Puan\``);
    content = [
      `🏆 **${store.title} — FINAL RESULT (${store.room.dateText})**`,
      ...topLines,
      ...(extraTop ? ['', `📋 **19–25. Sıralar:** ${extraTop}`] : []),
      '',
      'Katılan tüm ekiplere teşekkür ederiz! @everyone',
    ].join('\n');
  } else {
    const matchNums = Object.keys(store.matches).map(Number).sort((a, b) => a - b);
    const lastNum = matchNums[matchNums.length - 1] ?? matchCount;
    const lastMatch = store.matches[lastNum];
    const winner = lastMatch?.teams.find((t) => t.rank === 1)?.teamName ?? standings[0]?.teamName ?? '-';
    content = [
      `🟣 **${store.title} — LIVESCORE (${lastNum}. Maç Sonu)**`,
      `🏆 **WİN:** \`${winner}\` | ${roleMention}`,
      ...(extraTop ? [`📋 **19–25. Sıralar:** ${extraTop}`] : []),
    ].join('\n');
  }

  const files = [new AttachmentBuilder(png, { name: isResult ? 'SAT_Result.png' : 'SAT_LiveScore.png' })];

  await channel.send({ content, files });
  return {
    ok: true,
    channelName: 'name' in channel ? String(channel.name) : targetId,
    templateUsed: template,
  };
}

export async function publishRoomToDiscord(
  matchNumber: number,
  roomId: string,
  overrideChannelId?: string
): Promise<{ ok: boolean; error?: string; channelName?: string }> {
  const store = loadStore();
  const targetId = overrideChannelId ?? store.channels.passChannelId;
  const channel = await resolveSendableChannel(targetId);
  if (!channel) {
    return { ok: false, error: diagnoseMissingChannel('ID-Pass', targetId) };
  }

  store.room.lastRoomId = roomId;
  saveStore(store);
  notifyStoreChanged();

  const mapsList = store.room.maps.length > 0 ? store.room.maps : ['Erangel', 'Miramar'];
  const mapName = mapsList[(Math.max(1, matchNumber) - 1) % mapsList.length] ?? 'Erangel';
  const totalMatches = store.totalMatches || 4;
  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';

  const embed = new EmbedBuilder()
    .setColor(0xd92626)
    .setTitle(`🦅 ${store.title}`)
    .setDescription(
      [
        `**Match:** ${mapName} \`${matchNumber}/${totalMatches}\``,
        `**Room ID:** \`${roomId}\``,
        `**Pass:** \`${store.room.password}\``,
        `**Start:** ${store.room.startTime} TR · **Bekleme:** ${store.room.waitMinutes} Dakika`,
        '',
        'Tüm ekiplerin zamanında slotlarında bulunması rica olunur. Başarılar!',
      ].join('\n')
    );

  const bar = getBarAttachment('kirmizi.png');
  const files = bar ? [bar] : [];
  if (bar) embed.setImage('attachment://kirmizi.png');

  await channel.send({ content: roleMention, embeds: [embed], files });
  return { ok: true, channelName: 'name' in channel ? String(channel.name) : targetId };
}

export async function listGuildChannelsAndRoles(): Promise<{
  channels: Array<{ id: string; name: string; parentName: string }>;
  roles: Array<{ id: string; name: string }>;
}> {
  if (!client || status.state !== 'ready') return { channels: [], roles: [] };
  const guild = client.guilds.cache.first();
  if (!guild) return { channels: [], roles: [] };

  const allChannels = await guild.channels.fetch();
  const channels = [...allChannels.values()]
    .filter((c): c is NonNullable<typeof c> => Boolean(c && c.isTextBased()))
    .map((c) => ({
      id: c.id,
      name: c.name,
      parentName: c.parent?.name ?? '',
    }))
    .sort((a, b) => a.parentName.localeCompare(b.parentName, 'tr') || a.name.localeCompare(b.name, 'tr'));

  const allRoles = await guild.roles.fetch();
  const roles = [...allRoles.values()]
    .filter((r) => r.id !== guild.id && !r.managed)
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'tr'));

  return { channels, roles };
}

export async function autoConfigureSatChannels(): Promise<{
  ok: boolean;
  matched: string[];
  error?: string;
}> {
  const { channels, roles } = await listGuildChannelsAndRoles();
  if (channels.length === 0) {
    return { ok: false, matched: [], error: 'Bot sunucuda bağlı değil (önce Sat Organizasyon botu sunucuda olmalı).' };
  }

  const store = loadStore();
  const matched: string[] = [];
  const norm = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '');

  const findCh = (includesAll: string[], preferParent?: string) => {
    const candidates = channels.filter((c) => {
      const n = norm(c.name);
      return includesAll.every((k) => n.includes(k));
    });
    if (preferParent) {
      const pMatch = candidates.find((c) => norm(c.parentName).includes(norm(preferParent)));
      if (pMatch) return pMatch;
    }
    return candidates[0];
  };

  const slotCh = findCh(['scrim', 'slot'], 'emulator');
  if (slotCh) { store.channels.slotChannelId = slotCh.id; matched.push(`Slot -> #${slotCh.name}`); }

  const liveCh = findCh(['scrim', 'livescore'], 'emulator');
  if (liveCh) { store.channels.livescoreChannelId = liveCh.id; matched.push(`LiveScore -> #${liveCh.name}`); }

  const resCh = findCh(['scrim', 'result'], 'emulator');
  if (resCh) { store.channels.resultChannelId = resCh.id; matched.push(`Result -> #${resCh.name}`); }

  const passCh = findCh(['scrim', 'pass'], 'emulator');
  if (passCh) { store.channels.passChannelId = passCh.id; matched.push(`ID-Pass -> #${passCh.name}`); }

  // Logo kanallari: OrkunXL > Exon > Bulut + Scrim-Logo + extraLogoChannelIds
  const logoCandidates = channels.filter((c) => norm(c.name).includes('logo'));
  const orkunxlLogo = logoCandidates.find((c) => norm(c.parentName).includes('orkunxl'));
  const exonLogo = logoCandidates.find((c) => norm(c.parentName).includes('exon'));
  const bulutLogo = logoCandidates.find((c) => norm(c.parentName).includes('bulut'));
  const scrimLogo = logoCandidates.find((c) => norm(c.name).includes('scrim') && norm(c.name).includes('logo'));
  const primaryLogo = orkunxlLogo ?? exonLogo ?? bulutLogo ?? scrimLogo ?? logoCandidates[0];
  if (primaryLogo) {
    store.channels.logoChannelId = primaryLogo.id;
    matched.push(`Logo -> #${primaryLogo.name} (${primaryLogo.parentName || 'Genel'})`);
  }
  store.channels.extraLogoChannelIds = logoCandidates
    .map((c) => c.id)
    .filter((id) => id !== primaryLogo?.id);
  if (store.channels.extraLogoChannelIds.length > 0) {
    matched.push(`Ek Logo Kanallari -> ${store.channels.extraLogoChannelIds.length} kanal`);
  }

  const cmdCh = findCh(['komut'], 'orkunxl') ?? findCh(['komut'], 'bulut') ?? findCh(['scrim-bot-kullan'], 'exon');
  if (cmdCh) { store.channels.commandChannelId = cmdCh.id; matched.push(`Komut -> #${cmdCh.name}`); }

  const slotInCh = findCh(['slot', 'ayarla'], 'orkunxl') ?? findCh(['slot', 'ayarla'], 'bulut');
  if (slotInCh) { store.channels.slotInputChannelId = slotInCh.id; matched.push(`Slot Giris -> #${slotInCh.name}`); }

  const idPassRole = roles.find((r) => norm(r.name) === 'id pass') ?? roles.find((r) => norm(r.name).includes('id pass'));
  if (idPassRole) { store.channels.idPassRoleId = idPassRole.id; matched.push(`Rol -> @${idPassRole.name}`); }

  saveStore(store);
  return { ok: true, matched };
}

export async function syncTeamLogoToDiscord(
  teamName: string,
  logoFilePath?: string
): Promise<boolean> {
  const store = loadStore();
  const targetId = store.channels.logoChannelId;
  const channel = await resolveSendableChannel(targetId);
  if (!channel) return false;
  if (!logoFilePath || !fs.existsSync(logoFilePath)) return false;

  try {
    const ext = path.extname(logoFilePath) || '.png';
    const att = new AttachmentBuilder(logoFilePath, { name: `logo${ext}` });
    await channel.send({ content: `${teamName}`, files: [att] });
    return true;
  } catch {
    return false;
  }
}

let mirrorJobRunning = false;

export async function importAllHistoricalLogos(
  limitPerChannel = 300,
  mirrorToPrimary = true
): Promise<{
  ok: boolean;
  totalImported: number;
  mirroredCount: number;
  mirrorQueued: boolean;
  details: string[];
  error?: string;
}> {
  const store = loadStore();
  const ids = [...new Set([store.channels.logoChannelId, ...(store.channels.extraLogoChannelIds ?? [])].filter(Boolean))] as string[];
  if (ids.length === 0) {
    return {
      ok: false,
      totalImported: 0,
      mirroredCount: 0,
      mirrorQueued: false,
      details: [],
      error: 'Logo kanalı ayarlı değil. Önce "Kanalları Otomatik Bağla" butonuna basın.',
    };
  }
  let totalImported = 0;
  const details: string[] = [];
  const teamsToMirror = new Map<string, string>();

  // Check existing team names already posted in primary OrkunXL logo channel to avoid duplicates
  const existingPrimaryNames = new Set<string>();
  if (mirrorToPrimary && store.channels.logoChannelId) {
    try {
      const pCh = await resolveSendableChannel(store.channels.logoChannelId);
      if (pCh && 'messages' in pCh) {
        const recent = await pCh.messages.fetch({ limit: 100 });
        for (const m of recent.values()) {
          const line = m.content.split(/\r?\n/)[0]?.trim().toLowerCase();
          if (line && m.attachments.size > 0) existingPrimaryNames.add(line);
        }
      }
    } catch { /* ignore */ }
  }

  for (const id of ids) {
    const r = await importLogosFromChannel(id, limitPerChannel);
    if (r.ok) {
      totalImported += r.importedCount;
      details.push(`#${r.channelName}: ${r.importedCount} logo`);
      if (mirrorToPrimary && store.channels.logoChannelId && id !== store.channels.logoChannelId) {
        for (const tName of r.importedTeams) {
          if (existingPrimaryNames.has(tName.trim().toLowerCase())) continue;
          const team = loadStore().teams.find((t) => t.name === tName);
          if (team?.logoFile) {
            teamsToMirror.set(team.normalizedKey, path.join(LOGOS_DIR, team.logoFile));
          }
        }
      }
    }
  }

  let mirrorQueued = false;
  if (mirrorToPrimary && teamsToMirror.size > 0 && !mirrorJobRunning) {
    mirrorQueued = true;
    mirrorJobRunning = true;
    void (async () => {
      try {
        for (const [normKey, filePath] of teamsToMirror.entries()) {
          const team = loadStore().teams.find((t) => t.normalizedKey === normKey);
          if (team) {
            await syncTeamLogoToDiscord(team.name, filePath);
            await new Promise((res) => setTimeout(res, 1100));
          }
        }
      } finally {
        mirrorJobRunning = false;
      }
    })();
  }

  notifyStoreChanged();
  return { ok: true, totalImported, mirroredCount: teamsToMirror.size, mirrorQueued, details };
}

export async function importLogosFromChannel(
  channelId?: string,
  limit = 300
): Promise<{
  ok: boolean;
  importedCount: number;
  importedTeams: string[];
  scannedMessages: number;
  channelName?: string;
  error?: string;
}> {
  const store = loadStore();
  const targetId = channelId ?? store.channels.logoChannelId;
  const channel = await resolveSendableChannel(targetId);
  if (!channel || !('messages' in channel)) {
    return {
      ok: false,
      importedCount: 0,
      importedTeams: [],
      scannedMessages: 0,
      error: diagnoseMissingChannel('Logo', targetId),
    };
  }

  const collected: Message[] = [];
  let beforeId: string | undefined;
  while (collected.length < limit) {
    const batchSize = Math.min(100, limit - collected.length);
    const fetched = await channel.messages.fetch({ limit: batchSize, ...(beforeId ? { before: beforeId } : {}) });
    if (fetched.size === 0) break;
    collected.push(...fetched.values());
    beforeId = fetched.last()?.id;
    if (fetched.size < batchSize) break;
  }

  let importedCount = 0;
  const importedTeams = new Set<string>();
  // Process oldest to newest so newer logos for same team overwrite older ones
  for (const m of [...collected].reverse()) {
    if (m.attachments.size === 0) continue;
    const teamName = m.content.split(/\r?\n/)[0]?.trim();
    const att = m.attachments.find((a) => (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(a.name ?? ''));
    if (!teamName || !att) continue;
    try {
      const resp = await fetch(att.url);
      if (!resp.ok) continue;
      const buf = Buffer.from(await resp.arrayBuffer());
      const ext = path.extname(att.name || '.png') || '.png';
      const saved = upsertTeam(teamName, buf, ext, true);
      importedTeams.add(saved.name);
      importedCount++;
    } catch {
      // Skip broken attachment URL
    }
  }

  const finalStore = loadStore();
  finalStore.teams.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  saveStore(finalStore);
  notifyStoreChanged();
  return {
    ok: true,
    importedCount,
    importedTeams: [...importedTeams],
    scannedMessages: collected.length,
    channelName: 'name' in channel ? String(channel.name) : targetId,
  };
}

function hasManagePerm(msg: Message): boolean {
  if (!msg.member) return false;
  return (
    msg.member.permissions.has(PermissionsBitField.Flags.Administrator) ||
    msg.member.permissions.has(PermissionsBitField.Flags.ManageGuild) ||
    msg.member.permissions.has(PermissionsBitField.Flags.ManageChannels) ||
    msg.member.permissions.has(PermissionsBitField.Flags.ManageRoles)
  );
}

export async function refreshCommandGuideMessage(): Promise<{
  ok: boolean;
  channelName?: string;
  error?: string;
}> {
  const store = loadStore();
  const targetId = store.channels.commandChannelId;
  const channel = await resolveSendableChannel(targetId);
  if (!channel) {
    return { ok: false, error: diagnoseMissingChannel('Komut', targetId) };
  }

  try {
    if ('messages' in channel) {
      const pinned = await channel.messages.fetchPinned().catch(() => null);
      if (pinned) {
        for (const m of pinned.values()) {
          if (m.author.id === client?.user?.id) {
            await m.unpin().catch(() => undefined);
          }
        }
      }
    }

    const embed = new EmbedBuilder()
      .setColor(0xe11d48)
      .setTitle('📌 Sat Organizasyon — Güncel !! Komut Rehberi')
      .setDescription(
        [
          'Tüm Discord komutları artık **`!!`** ön eki ile çalışır (eski `.` komutları devre dışı bırakılmıştır):',
          '',
          '**📊 Tablo & Yayın Komutları**',
          '• `!!livescore` — Mor LiveScore tablosunu yayınlar',
          '• `!!livescore2` — Turkuaz LiveScore tablosunu yayınlar',
          '• `!!result` — Kırmızı Final Result (logolu) tablosunu yayınlar',
          '• `!!result2` — Kırmızı Final Result (logosuz) tablosunu yayınlar',
          '• `!!slot` / `!!slot2` — Slot listesi görselini yayınlar',
          '',
          '**🎮 Oda, Check-in & Yönetim**',
          '• `!!oda <maç_no> <oda_id> [#kanal]` — Oda ID & şifre dağıtır',
          '• `!!odaşifre <şifre>` — Varsayılan oda şifresini değiştirir',
          '• `!!pass #kanal [@rol]` — Check-in emoji atan takımları slota alır',
          '• `!!tikbelirle <emoji>` — Check-in emojisini ayarlar',
          '• `!!temizle` — Aktif maç ve slot listesini sıfırlar (logolar korunur)',
          '• `!!logo-tara [#kanal]` — Geçmiş logoları çeker',
          '• `!!rolal @rol` | `!!kilitle` | `!!kilitaç` | `!!kanal-ayarla` | `!!rol-ayarla`',
          '',
          '**📑 Google Sheets & Web Reji**',
          '• `!!sheets` — Bağlı Google Sheets tablosundan verileri çeker ve linki atar',
          '• `!!yardım` — Etkileşimli yardım butonlarını açar',
          '• **Web Reji:** https://orkunxl.proje1.workers.dev',
          '• **OBS Overlay (Şifresiz):** https://orkunxl.proje1.workers.dev/overlay.html',
        ].join('\n')
      )
      .setFooter({ text: 'Sat Organizasyon' });

    const sent = await channel.send({ embeds: [embed] });
    await sent.pin().catch(() => undefined);
    return { ok: true, channelName: 'name' in channel ? String(channel.name) : targetId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Komut rehberi güncellenemedi.' };
  }
}

async function handleDotCommand(msg: Message): Promise<void> {
  const raw = msg.content.trim();
  if (!raw.startsWith('!!')) return;

  const store = loadStore();
  const parts = raw.slice(2).trim().split(/\s+/);
  const cmd = (parts[0] ?? '').toLowerCase();
  const args = parts.slice(1);
  if (!cmd) return;

  if (cmd === 'yardım' || cmd === 'yardim' || cmd === 'help') {
    await msg.reply({ embeds: [buildHelpEmbed('genel')], components: [buildHelpButtons()] });
    return;
  }

  if (!hasManagePerm(msg)) return;

  if (cmd === 'kanal-ayarla') {
    const kind = (args[0] ?? '').toLowerCase();
    const ch = msg.mentions.channels.first();
    if (!ch) {
      await msg.reply('Kullanım: `!!kanal-ayarla <slot|livescore|result|pass|logo|komut|slotgiris> #kanal`');
      return;
    }
    if (kind === 'slot') store.channels.slotChannelId = ch.id;
    else if (kind === 'livescore') store.channels.livescoreChannelId = ch.id;
    else if (kind === 'result') store.channels.resultChannelId = ch.id;
    else if (kind === 'pass') store.channels.passChannelId = ch.id;
    else if (kind === 'logo') store.channels.logoChannelId = ch.id;
    else if (kind === 'komut') store.channels.commandChannelId = ch.id;
    else if (kind === 'slotgiris') store.channels.slotInputChannelId = ch.id;
    else {
      await msg.reply('Seçenekler: `slot`, `livescore`, `result`, `pass`, `logo`, `komut`, `slotgiris`');
      return;
    }
    saveStore(store);
    notifyStoreChanged();
    await msg.reply(`✅ **${kind}** kanalı <#${ch.id}> olarak ayarlandı.`);
    return;
  }

  if (cmd === 'logo-tara' || cmd === 'logotara') {
    const ch = msg.mentions.channels.first();
    const waitMsg = await msg.reply('⏳ Kanaldaki geçmiş logolar taranıyor...');
    const res = await importLogosFromChannel(ch?.id ?? store.channels.logoChannelId, 300);
    await waitMsg.edit(
      res.ok
        ? `✅ **#${res.channelName}** tarandı (${res.scannedMessages} mesaj): **${res.importedCount}** adet takım logosu içe aktarıldı!`
        : `❌ ${res.error}`
    );
    return;
  }

  if (cmd === 'rol-ayarla') {
    const role = msg.mentions.roles.first();
    if (!role) {
      await msg.reply('Kullanım: `!!rol-ayarla @ID PASS`');
      return;
    }
    store.channels.idPassRoleId = role.id;
    saveStore(store);
    notifyStoreChanged();
    await msg.reply(`✅ ID-Pass rolü <@&${role.id}> olarak ayarlandı.`);
    return;
  }

  if (cmd === 'temizle') {
    store.slots = [];
    store.matches = {};
    saveStore(store);
    notifyStoreChanged();
    await msg.reply('🧹 Aktif slotlar ve maç skorları temizlendi (kayıtlı takım logoları korundu).');
    return;
  }

  if (cmd === 'tikbelirle') {
    const emoji = args[0];
    if (!emoji) {
      await msg.reply('Kullanım: `!!tikbelirle ✅`');
      return;
    }
    store.channels.checkinEmoji = emoji;
    saveStore(store);
    notifyStoreChanged();
    await msg.reply(`✅ Check-in emojisi ayarlandı: ${emoji}`);
    return;
  }

  if (cmd === 'odaşifre' || cmd === 'odasifre') {
    const pass = args.join(' ').trim();
    if (!pass) {
      await msg.reply('Kullanım: `!!odaşifre SAT123`');
      return;
    }
    store.room.password = pass;
    saveStore(store);
    notifyStoreChanged();
    await msg.reply(`🔑 Oda şifresi güncellendi: \`${pass}\``);
    return;
  }

  if (cmd === 'oda') {
    const matchNum = Number(args[0]);
    const roomId = args[1];
    const targetCh = msg.mentions.channels.first()?.id ?? store.channels.passChannelId ?? msg.channelId;
    if (!Number.isInteger(matchNum) || matchNum < 1 || matchNum > 20 || !roomId) {
      await msg.reply('Kullanım: `!!oda <maç_no(1-20)> <oda_id> [#kanal]`');
      return;
    }
    const res = await publishRoomToDiscord(matchNum, roomId, targetCh);
    await msg.reply(res.ok ? `✅ Oda bilgisi <#${targetCh}> kanalına gönderildi.` : `❌ ${res.error}`);
    return;
  }

  if (cmd === 'sheets' || cmd === 'tablo') {
    if (!store.sheets.spreadsheetUrl && !store.sheets.appsScriptUrl) {
      await msg.reply('📊 Henüz bağlı Google Sheets tablosu yok. Web Reji panelindeki **📊 Google Sheets** sekmesinden tabloyu bağlayabilirsiniz.');
      return;
    }
    if (args[0]?.toLowerCase() === 'link' && store.sheets.spreadsheetUrl) {
      await msg.reply(`📊 **Bağlı Google Sheets:** ${store.sheets.spreadsheetUrl}`);
      return;
    }
    const waitMsg = await msg.reply('⏳ Google Sheets verileri senkronize ediliyor...');
    const res = await pullFromGoogleSheets();
    if (res.ok) {
      notifyStoreChanged();
      await waitMsg.edit(
        `✅ Google Sheets verisi çekildi (${res.summary})!` +
          (store.sheets.spreadsheetUrl ? `\n🔗 ${store.sheets.spreadsheetUrl}` : '')
      );
    } else {
      await waitMsg.edit(`❌ ${res.error}`);
    }
    return;
  }

  if (cmd === 'slot' || cmd === 'slot2' || cmd === 'slotlar') {
    if (store.sheets.appsScriptUrl || store.sheets.spreadsheetId) {
      const pulled = await pullFromGoogleSheets().catch(() => null);
      if (pulled?.ok) notifyStoreChanged();
    }
    const tpl: SlotTemplateId = cmd === 'slot2' ? 'slot_red_v2' : 'slot_red';
    const targetCh = msg.mentions.channels.first()?.id ?? store.channels.slotChannelId ?? msg.channelId;
    const res = await publishSlotToDiscord(tpl, targetCh);
    if (res.ok && targetCh !== msg.channelId) {
      await msg.reply(`✅ Slot görseli <#${targetCh}> kanalına yayınlandı.`);
    } else if (!res.ok) {
      await msg.reply(`❌ ${res.error}`);
    }
    return;
  }

  if (cmd === 'livescore' || cmd === 'livescore2' || cmd === 'live' || cmd === 'live-mavi') {
    if (store.sheets.appsScriptUrl || store.sheets.spreadsheetId) {
      const pulled = await pullFromGoogleSheets().catch(() => null);
      if (pulled?.ok) notifyStoreChanged();
    }
    const tpl: StandingsTemplateId =
      cmd === 'livescore2' || cmd === 'live-mavi' ? 'livescore_turquoise' : 'livescore_purple';
    const targetCh = msg.mentions.channels.first()?.id ?? store.channels.livescoreChannelId ?? msg.channelId;
    const res = await publishStandingsToDiscord(tpl, targetCh);
    if (res.ok && targetCh !== msg.channelId) {
      await msg.reply(`✅ LiveScore görseli <#${targetCh}> kanalına yayınlandı.`);
    } else if (!res.ok) {
      await msg.reply(`❌ ${res.error}`);
    }
    return;
  }

  if (cmd === 'result' || cmd === 'result2' || cmd === 'sonuçlar' || cmd === 'sonuclar') {
    if (store.sheets.appsScriptUrl || store.sheets.spreadsheetId) {
      const pulled = await pullFromGoogleSheets().catch(() => null);
      if (pulled?.ok) notifyStoreChanged();
    }
    const tpl: StandingsTemplateId = cmd === 'result2' ? 'result_red_v2' : 'result_red';
    const targetCh = msg.mentions.channels.first()?.id ?? store.channels.resultChannelId ?? msg.channelId;
    const res = await publishStandingsToDiscord(tpl, targetCh);
    if (res.ok && targetCh !== msg.channelId) {
      await msg.reply(`✅ Final Result görseli <#${targetCh}> kanalına yayınlandı.`);
    } else if (!res.ok) {
      await msg.reply(`❌ ${res.error}`);
    }
    return;
  }

  if (cmd === 'pass') {
    const ch = msg.mentions.channels.first();
    const role = msg.mentions.roles.first();
    if (!ch || !ch.isTextBased()) {
      await msg.reply('Kullanım: `!!pass #check-in-kanalı [@rol]`');
      return;
    }
    const msgs = await ch.messages.fetch({ limit: 80 });
    const emojiKey = store.channels.checkinEmoji;
    const newSlots: Array<{ slotNumber: number; teamName: string }> = [];
    let slotCursor = 3;
    let roleGiven = 0;

    for (const m of [...msgs.values()].reverse()) {
      if (m.author.bot) continue;
      const hasTick = m.reactions.cache.some(
        (r) => r.emoji.name === emojiKey || r.emoji.toString() === emojiKey
      );
      if (!hasTick) continue;
      const firstLine = m.content.split(/\r?\n/)[0]?.trim() ?? '';
      if (!firstLine) continue;
      if (slotCursor <= 25) {
        newSlots.push({ slotNumber: slotCursor++, teamName: firstLine.slice(0, 32) });
      }
      if (role && m.member && !m.member.roles.cache.has(role.id)) {
        try {
          await m.member.roles.add(role);
          roleGiven++;
        } catch { /* missing role hierarchy */ }
      }
    }

    store.slots = newSlots;
    if (role) store.channels.idPassRoleId = role.id;
    saveStore(store);
    notifyStoreChanged();
    await msg.reply(
      `✅ Check-in tarandı: **${newSlots.length}** takım slota alındı` +
        (role ? `, **${roleGiven}** kişiye <@&${role.id}> rolü verildi.` : '.')
    );
    return;
  }

  if (cmd === 'rolal') {
    const role = msg.mentions.roles.first();
    if (!role || !msg.guild) {
      await msg.reply('Kullanım: `!!rolal @ID PASS`');
      return;
    }
    await msg.guild.members.fetch().catch(() => undefined);
    let count = 0;
    for (const member of role.members.values()) {
      try {
        await member.roles.remove(role);
        count++;
        await new Promise((res) => setTimeout(res, 150));
      } catch { /* ignore */ }
    }
    await msg.reply(`✅ **${role.name}** rolü **${count}** üyeden alındı.`);
    return;
  }

  if ((cmd === 'kilitle' || cmd === 'kilitaç' || cmd === 'kilitac') && msg.guild && msg.channel.type === ChannelType.GuildText) {
    const lock = cmd === 'kilitle';
    await msg.channel.permissionOverwrites.edit(msg.guild.id, { SendMessages: lock ? false : null });
    await msg.reply(lock ? '🔒 Kanal mesajlara kilitlendi.' : '🔓 Kanal mesaj kilidi kaldırıldı.');
    return;
  }

  if (cmd === 'antiscam' || cmd === 'koruma') {
    const sub = (args[0] ?? 'durum').toLowerCase();
    if (sub === 'ac' || sub === 'aç' || sub === 'on') {
      store.antiScam.enabled = true;
      saveStore(store);
      notifyStoreChanged();
      await msg.reply('🛡️ Anti-Scam & Reklam Kalkanı **AÇILDI**.');
    } else if (sub === 'kapat' || sub === 'off') {
      store.antiScam.enabled = false;
      saveStore(store);
      notifyStoreChanged();
      await msg.reply('⚠️ Anti-Scam & Reklam Kalkanı **KAPATILDI**.');
    } else {
      await msg.reply(
        `🛡️ **Anti-Scam Durumu:** ${store.antiScam.enabled ? 'Aktif ✅' : 'Kapalı ❌'} · ` +
          `**Engellenen:** ${store.antiScam.blockedCount || 0} · ` +
          `**4 Görsel Engel:** ${store.antiScam.blockFourImageScam ? 'Açık' : 'Kapalı'} · ` +
          `**Çoklu Kanal Spam:** ${store.antiScam.blockCrossChannelBurst ? 'Açık' : 'Kapalı'}`
      );
    }
    return;
  }

  if (cmd === 'guard' || cmd === 'antinuke') {
    const cfg = store.antiNuke;
    const sub = (args[0] ?? 'durum').toLowerCase();
    const isOwnerOrAdmin =
      msg.author.id === msg.guild?.ownerId ||
      Boolean(msg.member?.permissions.has(PermissionsBitField.Flags.Administrator));

    if (sub === 'durum' || sub === 'status') {
      await msg.reply(
        [
          `🛡️ **Anti-Nuke Guard:** ${cfg.enabled ? 'Aktif ✅' : 'Kapalı ❌'} · **Engellenen:** ${cfg.blockedCount || 0}`,
          `🔊 **Organizatör Ses İzni:** ${cfg.allowOrganizerVoiceChannels ? `Açık (${cfg.maxVoiceChannelDeletesPerMinute}/dk silme limiti)` : 'Sıkı mod'}`,
          `📊 **Limitler (60 sn):** Ban \`${cfg.maxBansPerMinute}\` · Kick \`${cfg.maxKicksPerMinute}\` · Metin Sil \`${cfg.maxTextChannelDeletesPerMinute}\` · Rol Sil \`${cfg.maxRoleDeletesPerMinute}\``,
          `🤖 **İzinsiz Bot Engel:** ${cfg.blockUnauthorizedBots ? 'Açık' : 'Kapalı'} · 🪝 **Webhook Engel:** ${cfg.blockUnauthorizedWebhooks ? 'Açık' : 'Kapalı'} · **Beyaz Liste:** ${cfg.whitelistUserIds.length} kişi`,
        ].join('\n')
      );
      return;
    }

    if (!isOwnerOrAdmin) {
      await msg.reply('❌ Anti-Nuke ayarlarını yalnızca **Sunucu Sahibi** veya **Yönetici (Administrator)** değiştirebilir.');
      return;
    }

    if (sub === 'ac' || sub === 'aç' || sub === 'on') {
      cfg.enabled = true;
      saveStore(store);
      notifyStoreChanged();
      await msg.reply('🛡️ Scrim-Uyumlu Anti-Nuke Guard **AÇILDI**.');
      return;
    }

    if (sub === 'kapat' || sub === 'off') {
      cfg.enabled = false;
      saveStore(store);
      notifyStoreChanged();
      await msg.reply('⚠️ Anti-Nuke Guard **KAPATILDI**.');
      return;
    }

    if (sub === 'ekle' || sub === 'add' || sub === 'çıkar' || sub === 'cikar' || sub === 'remove') {
      const mentionedId = msg.mentions.users.first()?.id;
      const rawArgId = (args[1] ?? '').replace(/[<@!>]/g, '').trim();
      const targetId = mentionedId || (/^\d{17,21}$/.test(rawArgId) ? rawArgId : '');
      if (!targetId) {
        await msg.reply('Kullanım: `!!guard ekle @üye` veya `!!guard çıkar @üye`');
        return;
      }

      const isAdd = sub === 'ekle' || sub === 'add';
      const set = new Set(cfg.whitelistUserIds);
      if (isAdd) set.add(targetId);
      else set.delete(targetId);
      cfg.whitelistUserIds = [...set];
      saveStore(store);
      notifyStoreChanged();
      await msg.reply(
        isAdd
          ? `✅ <@${targetId}> Anti-Nuke **Beyaz Liste (Whitelist)** içine eklendi.`
          : `🗑️ <@${targetId}> Anti-Nuke **Beyaz Liste** içinden çıkarıldı.`
      );
      return;
    }

    await msg.reply('Kullanım: `!!guard [durum|aç|kapat|ekle @üye|çıkar @üye]`');
  }
}

const INVITE_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[a-z0-9-]+/i;
const SCAM_TEXT_REGEX = /(?:mrbeast.{0,35}(?:casino|bonus|crypto|giveaway|withdraw|promo)|free\s*nitro|steamcommunit[^y]|activate\s*code\s*for\s*bonus|withdrawal\s*success.{0,30}\$)/i;
const URL_REGEX = /https?:\/\/[^\s]+/i;

interface BurstEntry {
  channelId: string;
  messageId: string;
  ts: number;
  imageCount: number;
  hasLink: boolean;
}
const userBurstHistory = new Map<string, BurstEntry[]>();

function isAntiScamExemptMember(msg: Message): boolean {
  const perms = msg.member?.permissions;
  if (!perms) return false;
  return (
    perms.has(PermissionsBitField.Flags.Administrator) ||
    perms.has(PermissionsBitField.Flags.ManageGuild) ||
    perms.has(PermissionsBitField.Flags.ManageMessages) ||
    perms.has(PermissionsBitField.Flags.ManageChannels) ||
    perms.has(PermissionsBitField.Flags.ModerateMembers)
  );
}

function isAntiScamExemptChannel(msg: Message, store: ScrimStoreData): boolean {
  const parentId = msg.channel.isThread() ? msg.channel.parentId : null;
  const exemptSet = new Set<string>(
    [
      ...(store.antiScam.exemptChannelIds ?? []),
      store.channels.logoChannelId,
      ...(store.channels.extraLogoChannelIds ?? []),
      store.channels.commandChannelId,
      store.channels.slotInputChannelId,
    ].filter((x): x is string => Boolean(x))
  );
  return exemptSet.has(msg.channelId) || (parentId ? exemptSet.has(parentId) : false);
}

async function logAntiScamAction(store: ScrimStoreData, title: string, lines: string[]): Promise<void> {
  const ch = await resolveSendableChannel(store.antiScam.logChannelId);
  if (!ch) return;
  const embed = new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle(`🛡️ ${title}`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Sat Organizasyon · Anti-Scam Kalkanı' })
    .setTimestamp();
  await ch.send({ embeds: [embed] }).catch(() => undefined);
}

async function runAntiScamGuard(msg: Message): Promise<boolean> {
  const store = loadStore();
  if (!store.antiScam?.enabled || !msg.guild) return false;
  if (isAntiScamExemptMember(msg)) return false;

  const content = msg.content || '';
  const imageCount = msg.attachments.filter(
    (a) =>
      (a.contentType ?? '').toLowerCase().startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? '')
  ).size;
  const hasInvite = INVITE_REGEX.test(content);
  const hasScamPhrase = SCAM_TEXT_REGEX.test(content);
  const hasAnyLink = URL_REGEX.test(content) || hasInvite;
  const isExemptCh = isAntiScamExemptChannel(msg, store);
  const now = Date.now();

  for (const [k, list] of userBurstHistory) {
    const fresh = list.filter((e) => now - e.ts <= 60_000);
    if (fresh.length === 0) userBurstHistory.delete(k);
    else if (fresh.length !== list.length) userBurstHistory.set(k, fresh);
  }

  // Rule A: Cross-channel image/link burst (catch hacked-account waves fast)
  if (store.antiScam.blockCrossChannelBurst && (imageCount >= 1 || hasAnyLink)) {
    const key = `${msg.guild.id}:${msg.author.id}`;
    const list = (userBurstHistory.get(key) ?? []).filter((e) => now - e.ts <= 45_000);
    list.push({
      channelId: msg.channelId,
      messageId: msg.id,
      ts: now,
      imageCount,
      hasLink: hasAnyLink,
    });
    userBurstHistory.set(key, list);

    const distinctChannels = new Set(list.map((e) => e.channelId));
    const totalImages = list.reduce((s, e) => s + e.imageCount, 0);
    const anyLink = list.some((e) => e.hasLink);

    if (distinctChannels.size >= 2 && (totalImages >= 3 || anyLink)) {
      userBurstHistory.delete(key);
      for (const item of list) {
        try {
          if (item.channelId === msg.channelId && item.messageId === msg.id) {
            await msg.delete().catch(() => undefined);
          } else {
            const c = await msg.guild.channels.fetch(item.channelId).catch(() => null);
            if (c && c.isTextBased() && 'messages' in c) {
              await c.messages.delete(item.messageId).catch(() => undefined);
            }
          }
        } catch { /* ignore */ }
      }
      const timeoutMins = Math.max(10, Math.min(40320, Number(store.antiScam.timeoutMinutes) || 1440));
      if (msg.member?.moderatable) {
        await msg.member
          .timeout(timeoutMins * 60 * 1000, 'Anti-Scam: Çoklu kanal reklam/görsel spamı')
          .catch(() => undefined);
      }
      store.antiScam.blockedCount = (store.antiScam.blockedCount || 0) + 1;
      saveStore(store);
      notifyStoreChanged();
      await logAntiScamAction(store, 'Çoklu Kanal Reklam / Hacked Spam Engellendi', [
        `**Kullanıcı:** <@${msg.author.id}> (\`${msg.author.tag}\`)`,
        `**Kanallar:** ${[...distinctChannels].map((id) => `<#${id}>`).join(', ')}`,
        `**Silinen Mesaj:** ${list.length} adet (${totalImages} görsel)`,
        `**İşlem:** Mesajlar silindi · ${timeoutMins} dk susturuldu (Timeout)`,
      ]);
      return true;
    }
  }

  if (isExemptCh) return false;

  // Rule B: Single-message 4-image crypto/casino dump (matches MrBeast scam pattern)
  if (store.antiScam.blockFourImageScam && imageCount >= 4 && content.trim().length <= 25) {
    await msg.delete().catch(() => undefined);
    if (msg.member?.moderatable) {
      await msg.member
        .timeout(60 * 60 * 1000, 'Anti-Scam: 4 görselli reklam/kripto spam şüphesi')
        .catch(() => undefined);
    }
    store.antiScam.blockedCount = (store.antiScam.blockedCount || 0) + 1;
    saveStore(store);
    notifyStoreChanged();
    await logAntiScamAction(store, '4 Görselli Kripto / Casino Reklamı Silindi', [
      `**Kullanıcı:** <@${msg.author.id}> (\`${msg.author.tag}\`)`,
      `**Kanal:** <#${msg.channelId}> · **Görsel Sayısı:** ${imageCount}`,
      '**İşlem:** Mesaj silindi · 60 dk susturuldu (Timeout)',
    ]);
    return true;
  }

  // Rule C: Unauthorized Discord invite or phishing phrase
  if (store.antiScam.blockInvites && (hasInvite || hasScamPhrase)) {
    await msg.delete().catch(() => undefined);
    if (msg.member?.moderatable) {
      await msg.member
        .timeout(15 * 60 * 1000, 'Anti-Scam: İzinsiz davet / oltalama linki')
        .catch(() => undefined);
    }
    store.antiScam.blockedCount = (store.antiScam.blockedCount || 0) + 1;
    saveStore(store);
    notifyStoreChanged();
    await logAntiScamAction(store, 'İzinsiz Davet / Oltalama Linki Silindi', [
      `**Kullanıcı:** <@${msg.author.id}> (\`${msg.author.tag}\`)`,
      `**Kanal:** <#${msg.channelId}>`,
      '**İşlem:** Mesaj silindi · 15 dk susturuldu (Timeout)',
    ]);
    return true;
  }

  return false;
}

export async function startDiscordBot(): Promise<BotStatus> {
  const token = process.env.DISCORD_TOKEN?.trim();
  if (!token) {
    status = { state: 'disabled', guildCount: 0, error: 'DISCORD_TOKEN tanımlı değil' };
    return getBotStatus();
  }

  if (client) return getBotStatus();
  status = { state: 'connecting', guildCount: 0 };

  client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildWebhooks,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
    ],
  });

  registerAntiNukeGuard(client, notifyStoreChanged);

  client.once('clientReady', async () => {
    if (client?.user && client.user.username !== 'Sat Organizasyon') {
      await client.user.setUsername('Sat Organizasyon').catch((err) => {
        console.warn('[Sat Organizasyon] Kullanici adi degistirilemedi (Discord limit olabilir):', err?.message || err);
      });
    }
    if (client?.user && fs.existsSync(BOT_AVATAR_PATH)) {
      try {
        const avatarBuf = fs.readFileSync(BOT_AVATAR_PATH);
        const nextHash = createHash('sha256').update(avatarBuf).digest('hex');
        const prevHash = fs.existsSync(BOT_AVATAR_HASH_FILE)
          ? fs.readFileSync(BOT_AVATAR_HASH_FILE, 'utf8').trim()
          : '';
        if (!client.user.avatar || nextHash !== prevHash) {
          await client.user.setAvatar(avatarBuf);
          fs.mkdirSync(DATA_DIR, { recursive: true });
          fs.writeFileSync(BOT_AVATAR_HASH_FILE, nextHash, 'utf8');
          console.log('[Sat Organizasyon] Kirmizi avatar guncellendi!');
        }
      } catch (err) {
        console.warn('[Sat Organizasyon] Avatar guncellenemedi (Discord limit olabilir):', err instanceof Error ? err.message : err);
      }
    }
    if (client) {
      for (const guild of client.guilds.cache.values()) {
        if (guild.members.me && guild.members.me.nickname !== 'Sat Organizasyon') {
          await guild.members.me.setNickname('Sat Organizasyon').catch((err) => {
            console.warn(`[Sat Organizasyon] ${guild.name} sunucu takma adi ayarlanamadi:`, err?.message || err);
          });
        }
      }
    }
    const firstGuild = client?.guilds.cache.first();
    status = {
      state: 'ready',
      tag: client?.user?.tag,
      guildCount: client?.guilds.cache.size ?? 0,
      guildName: firstGuild?.name,
    };
    console.log(`[Sat Organizasyon] Baglandi: ${status.tag} (${status.guildCount} sunucu)`);
    notifyStoreChanged();
  });

  client.on('guildCreate', () => notifyStoreChanged());
  client.on('guildDelete', () => notifyStoreChanged());

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith('sat_help:')) return;
    const memberPerms = interaction.memberPermissions;
    const isAdmin =
      memberPerms?.has(PermissionsBitField.Flags.Administrator) ||
      memberPerms?.has(PermissionsBitField.Flags.ManageGuild) ||
      memberPerms?.has(PermissionsBitField.Flags.ManageChannels);
    if (!isAdmin) {
      await interaction.reply({ content: 'Bu menüyü yalnızca yetkililer kullanabilir.', ephemeral: true }).catch(() => undefined);
      return;
    }
    const page = interaction.customId.split(':')[1] as 'genel' | 'scrim' | 'yonetim' | 'kapat';
    if (page === 'kapat') {
      await interaction.message.delete().catch(() => undefined);
      return;
    }
    await interaction.update({ embeds: [buildHelpEmbed(page)], components: [buildHelpButtons()] });
  });

  client.on('messageCreate', async (msg) => {
    if (msg.author.bot || !msg.guild) return;
    try {
      if (await runAntiScamGuard(msg)) return;
      const store = loadStore();
      const logoChannels = [
        store.channels.logoChannelId,
        ...(store.channels.extraLogoChannelIds ?? []),
      ].filter(Boolean);

      // Komutsuz Logo Yükleme: Logo kanallarında takım adı + resim eki (. veya ! komutları hariç)
      if (
        logoChannels.includes(msg.channelId) &&
        msg.attachments.size > 0 &&
        !msg.content.trim().startsWith('.') &&
        !msg.content.trim().startsWith('!')
      ) {
        const teamName = msg.content.split(/\r?\n/)[0]?.trim();
        const att = msg.attachments.find(
          (a) =>
            ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes((a.contentType ?? '').toLowerCase()) ||
            /\.(png|jpe?g|webp)$/i.test(a.name ?? '')
        );
        if (teamName && att) {
          const resp = await fetch(att.url);
          if (!resp.ok) return;
          const buf = Buffer.from(await resp.arrayBuffer());
          const ext = path.extname(att.name || '.png') || '.png';
          upsertTeam(teamName, buf, ext);
          notifyStoreChanged();
          await msg.react('✅').catch(() => undefined);
          await msg.reply(`✅ **${teamName}** logosu kaydedildi ve Web Reji ile eşitlendi!`);
          return;
        }
      }

      // Bulut Tarzı Komutsuz Slot Giriş Kanalı (#丨slot-ayarla)
      if (
        store.channels.slotInputChannelId &&
        msg.channelId === store.channels.slotInputChannelId &&
        !msg.content.trim().startsWith('.') &&
        !msg.content.trim().startsWith('!') &&
        hasManagePerm(msg)
      ) {
        const lines = msg.content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length >= 3) {
          let cursor = 3;
          const newSlots: Array<{ slotNumber: number; teamName: string }> = [];
          for (const line of lines) {
            const m = line.match(/^(\d{1,2})\s*[:\-\.\)]\s*(.+)$/);
            if (m) {
              newSlots.push({ slotNumber: Number(m[1]), teamName: m[2].trim().slice(0, 32) });
            } else if (cursor <= 25) {
              newSlots.push({ slotNumber: cursor++, teamName: line.slice(0, 32) });
            }
          }
          store.slots = newSlots.sort((a, b) => a.slotNumber - b.slotNumber);
          saveStore(store);
          notifyStoreChanged();
          await msg.react('✅').catch(() => undefined);
          await msg.reply(`✅ **${newSlots.length}** takım slota alındı! Görsel için \`!!slot\` yazabilirsiniz.`);
          return;
        }
      }

      await handleDotCommand(msg);
    } catch (err) {
      console.error('[Discord Bot] Komut hatasi:', err);
    }
  });

  client.login(token).catch((err) => {
    status = {
      state: 'error',
      guildCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
    console.warn('[Discord Bot] Giris yapilamadi (Hizli Reji calismaya devam ediyor):', status.error);
  });

  return getBotStatus();
}
