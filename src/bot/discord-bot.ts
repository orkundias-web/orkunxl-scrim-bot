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
  getPublicSnapshot,
  loadStore,
  PROJECT_ROOT,
  saveStore,
  upsertTeam,
} from '../core/store.js';
import {
  renderSlotListPng,
  renderStandingsPng,
  type SlotTemplateId,
  type StandingsTemplateId,
} from '../render/table-renderer.js';

export interface BotStatus {
  state: 'disabled' | 'connecting' | 'ready' | 'error';
  tag?: string;
  guildCount: number;
  guildName?: string;
  error?: string;
}

const BARS_DIR = path.join(PROJECT_ROOT, 'assets', 'bars');

let client: Client | null = null;
let status: BotStatus = { state: 'disabled', guildCount: 0 };

export function getBotStatus(): BotStatus {
  return { ...status };
}

function getBarAttachment(barFile: string): AttachmentBuilder | undefined {
  const p = path.join(BARS_DIR, barFile);
  return fs.existsSync(p) ? new AttachmentBuilder(p, { name: barFile }) : undefined;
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
      .setTitle('🏆 SAT Scrim Botu — Scrim & Tablo Komutları')
      .setDescription(
        [
          '**Komutsuz Logo Yükleme:** `#logo-yükleme` kanalına **Takım Adı** yazıp logo görseli ekleyin → otomatik kaydedilir.',
          '`.temizle` — Aktif scrim slot ve maç verilerini sıfırlar (logolar korunur)',
          '`.tikbelirle <emoji>` — Check-in emojisini ayarlar (şu an: ' + store.channels.checkinEmoji + ')',
          '`.pass #kanal [@rol]` — Emoji atan takımları slot listesine alır + rol verir',
          '`.slot` / `.slot2` — Kırmızı Slot PNG üretip `#scrim-slot` kanalına atar',
          '`.livescore` / `.livescore2` — Mor/Turkuaz LiveScore PNG + `WİN` mesajını `#scrim-livescore` kanalına atar',
          '`.result` / `.result2` — Kırmızı Final Result PNG + İlk 3 mesajını `#scrim-result` kanalına atar',
          '`.odaşifre <şifre>` — Oda şifresini günceller',
          '`.oda <maç_no> <oda_id> [#kanal]` — Oda bilgilerini renkli çubukla dağıtır',
        ].join('\n')
      )
      .setFooter({ text: 'SAT Organization · Hızlı Reji + Exon 2.0' });
  }
  if (page === 'yonetim') {
    return new EmbedBuilder()
      .setColor(0x8b3dff)
      .setTitle('🛡️ SAT Scrim Botu — Kurulum & Yönetim')
      .setDescription(
        [
          '`.kanal-ayarla <slot|livescore|result|pass|logo> #kanal` — Hedef kanalları bağlar',
          '`.rol-ayarla @ID PASS` — Oda bilgisi rolünü ayarlar',
          '`.rolal @rol` — Belirtilen rolü tüm üyelerden toplu alır',
          '`.kilitle` / `.kilitaç` — Bulunulan kanalı `@everyone` için kilitler / açar',
        ].join('\n')
      )
      .setFooter({ text: 'SAT Organization · Yalnızca Yetkililer' });
  }
  return new EmbedBuilder()
    .setColor(0xd92626)
    .setTitle('🦅 SAT Scrim Studio — Hızlı Yardım')
    .setDescription(
      [
        'Google E-Tablo gerektirmez, sonuçları doğrudan **hedef kanallara** yollar ve **Hızlı Reji** paneliyle eşzamanlı çalışır.',
        '',
        `**Kayıtlı Takım / Logo:** ${store.teams.length}`,
        `**Aktif Slot:** ${store.slots.length} | **Girilen Maç:** ${Object.keys(store.matches).length}/4`,
        '',
        'Aşağıdaki butonlardan komut kategorisini seçin:',
      ].join('\n')
    )
    .setFooter({ text: 'SAT Organization · Sıfır Maliyetli Hızlı Reji' });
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
    return { ok: false, error: 'Bot bağlı değil veya Slot kanalı ayarlı değil (.kanal-ayarla slot #kanal).' };
  }

  const subtitle = `${store.room.dateText} · ${store.room.startTime} TR`;
  const png = await renderSlotListPng(store.slots, { template, subtitle });
  const extraSlots = store.slots
    .filter((s) => s.slotNumber < 3 || s.slotNumber > 22)
    .sort((a, b) => a.slotNumber - b.slotNumber)
    .map((s) => `**SLOT ${s.slotNumber}:** ${s.teamName}`);

  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';
  const mapsText = store.room.maps.map((m) => m.toUpperCase()).join(' - ');
  const bar = getBarAttachment('kirmizi.png');

  const lines = [
    `📅 **Tarih:** ${store.room.dateText} | ⏰ **Saat:** ${store.room.startTime} TR`,
    `🗺️ **Haritalar:** ${mapsText}`,
    `🔔 Tüm ekiplerin maçtan en geç 10 dk önce ses odalarında hazır bulunması rica olunur. ${roleMention}`,
  ];
  if (extraSlots.length > 0) {
    lines.push('', ...extraSlots);
  }

  const files = [new AttachmentBuilder(png, { name: 'SAT_Slot.png' })];
  if (bar) files.push(bar);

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
      error: isResult
        ? 'Bot bağlı değil veya Result kanalı ayarlı değil (.kanal-ayarla result #kanal).'
        : 'Bot bağlı değil veya LiveScore kanalı ayarlı değil (.kanal-ayarla livescore #kanal).',
    };
  }

  const png = await renderStandingsPng(standings, { template, subtitle: recommendedSubtitle });
  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';

  let content = '';
  let barFile = 'kirmizi.png';

  if (isResult) {
    const top3 = standings.slice(0, 3);
    const medals = ['🥇 1.', '🥈 2.', '🥉 3.'];
    const topLines = top3.map((t, idx) => `${medals[idx]} **${t.teamName}** — \`${t.totalPoints} Puan\``);
    content = [
      `🏆 **${store.title} — FINAL RESULT (${store.room.dateText})**`,
      ...topLines,
      '',
      'Katılan tüm ekiplere teşekkür ederiz! @everyone',
    ].join('\n');
    barFile = 'kirmizi.png';
  } else {
    const matchNums = Object.keys(store.matches).map(Number).sort((a, b) => a - b);
    const lastNum = matchNums[matchNums.length - 1] ?? matchCount;
    const lastMatch = store.matches[lastNum];
    const winner = lastMatch?.teams.find((t) => t.rank === 1)?.teamName ?? standings[0]?.teamName ?? '-';
    content = [
      `🟣 **${store.title} — LIVESCORE (${lastNum}. Maç Sonu)**`,
      `🏆 **WİN:** \`${winner}\` | ${roleMention}`,
    ].join('\n');
    barFile = template === 'livescore_turquoise' ? 'Turkuaz.png' : 'Mor.png';
  }

  const files = [new AttachmentBuilder(png, { name: isResult ? 'SAT_Result.png' : 'SAT_LiveScore.png' })];
  const bar = getBarAttachment(barFile);
  if (bar) files.push(bar);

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
    return { ok: false, error: 'Bot bağlı değil veya ID-Pass kanalı ayarlı değil (.kanal-ayarla pass #kanal).' };
  }

  store.room.lastRoomId = roomId;
  saveStore(store);

  const mapName = store.room.maps[Math.max(0, Math.min(3, matchNumber - 1))] ?? 'Erangel';
  const roleMention = store.channels.idPassRoleId ? `<@&${store.channels.idPassRoleId}>` : '@ID PASS';

  const embed = new EmbedBuilder()
    .setColor(0xd92626)
    .setTitle(`🦅 ${store.title}`)
    .setDescription(
      [
        `**Match:** ${mapName} \`${matchNumber}/4\``,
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

function hasManagePerm(msg: Message): boolean {
  if (!msg.member) return false;
  return (
    msg.member.permissions.has(PermissionsBitField.Flags.Administrator) ||
    msg.member.permissions.has(PermissionsBitField.Flags.ManageChannels) ||
    msg.member.permissions.has(PermissionsBitField.Flags.ManageMessages)
  );
}

async function handleDotCommand(msg: Message): Promise<void> {
  const raw = msg.content.trim();
  if (!raw.startsWith('.')) return;

  const parts = raw.slice(1).trim().split(/\s+/);
  const cmd = (parts[0] ?? '').toLowerCase();
  const args = parts.slice(1);

  if (cmd === 'yardım' || cmd === 'yardim' || cmd === 'help') {
    await msg.reply({ embeds: [buildHelpEmbed('genel')], components: [buildHelpButtons()] });
    return;
  }

  if (!hasManagePerm(msg)) return;

  const store = loadStore();

  if (cmd === 'kanal-ayarla') {
    const kind = (args[0] ?? '').toLowerCase();
    const ch = msg.mentions.channels.first();
    if (!ch) {
      await msg.reply('Kullanım: `.kanal-ayarla <slot|livescore|result|pass|logo> #kanal`');
      return;
    }
    if (kind === 'slot') store.channels.slotChannelId = ch.id;
    else if (kind === 'livescore') store.channels.livescoreChannelId = ch.id;
    else if (kind === 'result') store.channels.resultChannelId = ch.id;
    else if (kind === 'pass') store.channels.passChannelId = ch.id;
    else if (kind === 'logo') store.channels.logoChannelId = ch.id;
    else {
      await msg.reply('Geçersiz tür. Seçenekler: `slot`, `livescore`, `result`, `pass`, `logo`');
      return;
    }
    saveStore(store);
    await msg.reply(`✅ **${kind}** kanalı <#${ch.id}> olarak ayarlandı.`);
    return;
  }

  if (cmd === 'rol-ayarla') {
    const role = msg.mentions.roles.first();
    if (!role) {
      await msg.reply('Kullanım: `.rol-ayarla @ID PASS`');
      return;
    }
    store.channels.idPassRoleId = role.id;
    saveStore(store);
    await msg.reply(`✅ ID-Pass rolü <@&${role.id}> olarak ayarlandı.`);
    return;
  }

  if (cmd === 'temizle') {
    store.slots = [];
    store.matches = {};
    saveStore(store);
    await msg.reply('🧹 Aktif slotlar ve maç skorları temizlendi (kayıtlı takım logoları korundu).');
    return;
  }

  if (cmd === 'tikbelirle') {
    const emoji = args[0];
    if (!emoji) {
      await msg.reply('Kullanım: `.tikbelirle ✅`');
      return;
    }
    store.channels.checkinEmoji = emoji;
    saveStore(store);
    await msg.reply(`✅ Check-in emojisi ayarlandı: ${emoji}`);
    return;
  }

  if (cmd === 'odaşifre' || cmd === 'odasifre') {
    const pass = args.join(' ').trim();
    if (!pass) {
      await msg.reply('Kullanım: `.odaşifre SAT123`');
      return;
    }
    store.room.password = pass;
    saveStore(store);
    await msg.reply(`🔑 Oda şifresi güncellendi: \`${pass}\``);
    return;
  }

  if (cmd === 'oda') {
    const matchNum = Number(args[0]);
    const roomId = args[1];
    const targetCh = msg.mentions.channels.first()?.id ?? msg.channelId;
    if (!matchNum || !roomId) {
      await msg.reply('Kullanım: `.oda <maç_no> <oda_id> [#kanal]`');
      return;
    }
    const res = await publishRoomToDiscord(matchNum, roomId, targetCh);
    await msg.reply(res.ok ? `✅ Oda bilgisi gönderildi.` : `❌ ${res.error}`);
    return;
  }

  if (cmd === 'slot' || cmd === 'slot2') {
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

  if (cmd === 'livescore' || cmd === 'livescore2') {
    const tpl: StandingsTemplateId = cmd === 'livescore2' ? 'livescore_turquoise' : 'livescore_purple';
    const targetCh = msg.mentions.channels.first()?.id ?? store.channels.livescoreChannelId ?? msg.channelId;
    const res = await publishStandingsToDiscord(tpl, targetCh);
    if (res.ok && targetCh !== msg.channelId) {
      await msg.reply(`✅ LiveScore görseli <#${targetCh}> kanalına yayınlandı.`);
    } else if (!res.ok) {
      await msg.reply(`❌ ${res.error}`);
    }
    return;
  }

  if (cmd === 'result' || cmd === 'result2') {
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
      await msg.reply('Kullanım: `.pass #check-in-kanalı [@rol]`');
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
    await msg.reply(
      `✅ Check-in tarandı: **${newSlots.length}** takım slota alındı` +
        (role ? `, **${roleGiven}** kişiye <@&${role.id}> rolü verildi.` : '.')
    );
    return;
  }

  if (cmd === 'rolal') {
    const role = msg.mentions.roles.first();
    if (!role || !msg.guild) {
      await msg.reply('Kullanım: `.rolal @ID PASS`');
      return;
    }
    let count = 0;
    for (const member of role.members.values()) {
      try {
        await member.roles.remove(role);
        count++;
      } catch { /* ignore */ }
    }
    await msg.reply(`✅ **${role.name}** rolü **${count}** üyeden alındı.`);
    return;
  }

  if ((cmd === 'kilitle' || cmd === 'kilitaç' || cmd === 'kilitac') && msg.guild && msg.channel.type === ChannelType.GuildText) {
    const lock = cmd === 'kilitle';
    await msg.channel.permissionOverwrites.edit(msg.guild.id, { SendMessages: !lock });
    await msg.reply(lock ? '🔒 Kanal mesajlara kilitlendi.' : '🔓 Kanal mesajlara açıldı.');
  }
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
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
    ],
  });

  client.once('clientReady', () => {
    const firstGuild = client?.guilds.cache.first();
    status = {
      state: 'ready',
      tag: client?.user?.tag,
      guildCount: client?.guilds.cache.size ?? 0,
      guildName: firstGuild?.name,
    };
    console.log(`[Discord Bot] Baglandi: ${status.tag} (${status.guildCount} sunucu)`);
  });

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith('sat_help:')) return;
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
      const store = loadStore();
      // Komutsuz Logo Yükleme: Logo kanalında takım adı + resim eki
      if (store.channels.logoChannelId && msg.channelId === store.channels.logoChannelId && msg.attachments.size > 0) {
        const teamName = msg.content.split(/\r?\n/)[0]?.trim();
        const att = msg.attachments.find((a) => (a.contentType ?? '').startsWith('image/'));
        if (teamName && att) {
          const resp = await fetch(att.url);
          const buf = Buffer.from(await resp.arrayBuffer());
          const ext = path.extname(att.name || '.png') || '.png';
          upsertTeam(teamName, buf, ext);
          await msg.react('✅').catch(() => undefined);
          await msg.reply(`✅ **${teamName}** logosu kaydedildi!`);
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
