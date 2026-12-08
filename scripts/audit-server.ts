import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  ChannelType,
  Client,
  GatewayIntentBits,
  PermissionsBitField,
  type GuildBasedChannel,
} from 'discord.js';

const TOKEN = process.env.DISCORD_TOKEN?.trim();
const TARGET_GUILD_ID = process.env.GUILD_ID?.trim();

if (!TOKEN) {
  console.error('HATA: .env dosyasinda DISCORD_TOKEN bos! Lutfen Bot Tokenini .env dosyasina yapistir.');
  process.exit(1);
}

const DANGEROUS_PERMS: Array<{ flag: bigint; label: string }> = [
  { flag: PermissionsBitField.Flags.Administrator, label: 'Administrator' },
  { flag: PermissionsBitField.Flags.ManageGuild, label: 'ManageGuild' },
  { flag: PermissionsBitField.Flags.ManageChannels, label: 'ManageChannels' },
  { flag: PermissionsBitField.Flags.ManageRoles, label: 'ManageRoles' },
  { flag: PermissionsBitField.Flags.ManageWebhooks, label: 'ManageWebhooks' },
  { flag: PermissionsBitField.Flags.BanMembers, label: 'BanMembers' },
  { flag: PermissionsBitField.Flags.KickMembers, label: 'KickMembers' },
  { flag: PermissionsBitField.Flags.MentionEveryone, label: 'MentionEveryone' },
];

function channelTypeLabel(type: ChannelType): string {
  switch (type) {
    case ChannelType.GuildText: return 'Metin';
    case ChannelType.GuildVoice: return 'Ses';
    case ChannelType.GuildCategory: return 'Kategori';
    case ChannelType.GuildAnnouncement: return 'Duyuru';
    case ChannelType.GuildStageVoice: return 'Sahne';
    case ChannelType.GuildForum: return 'Forum';
    case ChannelType.GuildMedia: return 'Medya';
    default: return `Tip(${type})`;
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
  ],
});

client.once('ready', async () => {
  try {
    console.log(`Bot baglandi (salt-okunur): ${client.user?.tag}`);

    const guilds = await client.guilds.fetch();
    if (guilds.size === 0) {
      console.error('HATA: Bot hicbir sunucuda bulunamadi! Once botu SAT Organization sunucusuna davet et.');
      process.exit(1);
    }

    const chosenPartial = TARGET_GUILD_ID
      ? guilds.get(TARGET_GUILD_ID)
      : guilds.first();

    if (!chosenPartial) {
      console.error(`HATA: GUILD_ID=${TARGET_GUILD_ID} bulunamadi. Mevcut sunucular:`, [...guilds.values()].map(g => `${g.name} (${g.id})`));
      process.exit(1);
    }

    const guild = await chosenPartial.fetch();
    const channels = await guild.channels.fetch();
    const roles = await guild.roles.fetch();
    const emojis = await guild.emojis.fetch();

    let membersFetched = false;
    let bots: Array<{ tag: string; id: string; roles: string[]; dangerous: string[] }> = [];
    try {
      const members = await guild.members.fetch();
      membersFetched = true;
      bots = members
        .filter((m) => m.user.bot)
        .map((m) => {
          const dangerous = DANGEROUS_PERMS
            .filter((p) => m.permissions.has(p.flag))
            .map((p) => p.label);
          return {
            tag: m.user.tag,
            id: m.id,
            roles: m.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.name),
            dangerous,
          };
        });
    } catch {
      console.warn('UYARI: Server Members Intent acik degilse tum bot/uye listesi tam cekilemeyebilir.');
    }

    const lines: string[] = [];
    lines.push(`# ${guild.name} — Salt-Okunur Sunucu Denetim Raporu`);
    lines.push('');
    lines.push(`- **Sunucu ID:** \`${guild.id}\``);
    lines.push(`- **Üye Sayısı:** ${guild.memberCount}`);
    lines.push(`- **Doğrulama Seviyesi:** ${guild.verificationLevel}`);
    lines.push(`- **2FA Moderasyon Zorunluluğu:** ${guild.mfaLevel === 1 ? 'Açık ✅' : 'Kapalı ⚠️'}`);
    lines.push(`- **Özellikler:** ${guild.features.join(', ') || 'Yok'}`);
    lines.push(`- **Emoji Sayısı:** ${emojis.size}`);
    lines.push('');

    // Categories & Channels
    lines.push('## 1. Kategoriler ve Kanallar');
    const allChannels = [...channels.values()].filter((c): c is GuildBasedChannel => c !== null);
    const categories = allChannels
      .filter((c) => c.type === ChannelType.GuildCategory)
      .sort((a, b) => ('position' in a ? a.position : 0) - ('position' in b ? b.position : 0));

    const uncategorized = allChannels
      .filter((c) => c.type !== ChannelType.GuildCategory && !c.parentId)
      .sort((a, b) => ('position' in a ? a.position : 0) - ('position' in b ? b.position : 0));

    if (uncategorized.length > 0) {
      lines.push('### (Kategorisiz Kanallar)');
      for (const ch of uncategorized) {
        lines.push(`- [${channelTypeLabel(ch.type)}] \`${ch.name}\` (\`${ch.id}\`)`);
      }
      lines.push('');
    }

    for (const cat of categories) {
      lines.push(`### 📁 ${cat.name} (\`${cat.id}\`)`);
      const children = allChannels
        .filter((c) => c.parentId === cat.id)
        .sort((a, b) => ('position' in a ? a.position : 0) - ('position' in b ? b.position : 0));
      if (children.length === 0) {
        lines.push('- *(Boş kategori)*');
      } else {
        for (const ch of children) {
          const everyonePerm = 'permissionOverwrites' in ch ? ch.permissionOverwrites.cache.get(guild.id) : undefined;
          const hiddenForEveryone = everyonePerm?.deny.has(PermissionsBitField.Flags.ViewChannel) ? ' 🔒Gizli' : '';
          const readOnlyForEveryone = everyonePerm?.deny.has(PermissionsBitField.Flags.SendMessages) ? ' 🔇Salt-Okunur' : '';
          lines.push(`- [${channelTypeLabel(ch.type)}] \`${ch.name}\` (\`${ch.id}\`)${hiddenForEveryone}${readOnlyForEveryone}`);
        }
      }
      lines.push('');
    }

    // Roles & Dangerous Permissions
    lines.push('## 2. Roller ve Tehlikeli İzin Denetimi');
    lines.push('| Sıra | Rol Adı | ID | Yönetilen (Bot) | Tehlikeli İzinler |');
    lines.push('| ---: | :--- | :--- | :---: | :--- |');
    const sortedRoles = [...roles.values()].sort((a, b) => b.position - a.position);
    for (const role of sortedRoles) {
      const dangerous = DANGEROUS_PERMS
        .filter((p) => role.permissions.has(p.flag))
        .map((p) => p.label);
      lines.push(
        `| ${role.position} | \`${role.name}\` | \`${role.id}\` | ${role.managed ? '🤖' : ''} | ${dangerous.length ? '⚠️ ' + dangerous.join(', ') : 'Temiz ✅'} |`
      );
    }
    lines.push('');

    // Bots
    lines.push('## 3. Sunucudaki Botlar');
    if (!membersFetched) {
      lines.push('_Server Members Intent kapalı olduğu için bot listesi çekilemedi._');
    } else if (bots.length === 0) {
      lines.push('_Bot bulunamadı._');
    } else {
      lines.push('| Bot | ID | Roller | Tehlikeli İzinler |');
      lines.push('| :--- | :--- | :--- | :--- |');
      for (const b of bots) {
        lines.push(`| \`${b.tag}\` | \`${b.id}\` | ${b.roles.join(', ') || '-'} | ${b.dangerous.length ? '⚠️ ' + b.dangerous.join(', ') : 'Temiz ✅'} |`);
      }
    }

    const outDir = path.resolve('audit-reports');
    fs.mkdirSync(outDir, { recursive: true });
    const outMd = path.join(outDir, 'sat_server_audit.md');
    fs.writeFileSync(outMd, lines.join('\n'), 'utf8');

    console.log(`\nBASARILI! Rapor olusturuldu: ${outMd}`);
    console.log(`Toplam Kategori: ${categories.length} | Toplam Kanal: ${allChannels.length - categories.length} | Toplam Rol: ${sortedRoles.length} | Bot: ${bots.length}`);
  } catch (err) {
    console.error('Denetim sirasinda hata:', err);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

client.login(TOKEN).catch((err) => {
  console.error('Discord baglanti hatasi:', err?.message || err);
  process.exit(1);
});
