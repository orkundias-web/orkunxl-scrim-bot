import {
  AuditLogEvent,
  ChannelType,
  Client,
  EmbedBuilder,
  Guild,
  PermissionsBitField,
} from 'discord.js';
import { loadStore, saveStore, type AntiNukeConfig } from '../core/store.js';

const WINDOW_MS = 60_000;
const AUDIT_LOOKBACK_MS = 15_000;
const PUNISH_COOLDOWN_MS = 10_000;

const DANGEROUS_PERMS = [
  PermissionsBitField.Flags.Administrator,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.ManageChannels,
  PermissionsBitField.Flags.ManageRoles,
  PermissionsBitField.Flags.BanMembers,
  PermissionsBitField.Flags.KickMembers,
  PermissionsBitField.Flags.ManageWebhooks,
  PermissionsBitField.Flags.ModerateMembers,
];

const actionBuckets = new Map<string, number[]>();
const recentPunishments = new Map<string, number>();
const seenAuditIds = new Map<string, number>();

function recordAndCheckThreshold(bucketKey: string, limit: number, windowMs = WINDOW_MS): number {
  const now = Date.now();
  const prev = actionBuckets.get(bucketKey) ?? [];
  const fresh = prev.filter((ts) => now - ts <= windowMs);
  fresh.push(now);
  actionBuckets.set(bucketKey, fresh);

  if (actionBuckets.size > 500) {
    for (const [k, list] of actionBuckets) {
      if (list.every((ts) => now - ts > windowMs)) actionBuckets.delete(k);
    }
  }

  return fresh.length >= Math.max(1, limit) ? fresh.length : 0;
}

function markAuditSeen(entryId?: string): boolean {
  if (!entryId) return true;
  const now = Date.now();
  if (seenAuditIds.has(entryId)) return false;
  seenAuditIds.set(entryId, now);
  if (seenAuditIds.size > 500) {
    for (const [id, ts] of seenAuditIds) {
      if (now - ts > 120_000) seenAuditIds.delete(id);
    }
  }
  return true;
}

function isExemptExecutor(guild: Guild, client: Client, executorId: string | undefined, cfg: AntiNukeConfig): boolean {
  if (!executorId) return false;
  if (executorId === client.user?.id) return true;
  if (executorId === guild.ownerId) return true;
  return Array.isArray(cfg.whitelistUserIds) && cfg.whitelistUserIds.includes(executorId);
}

interface ResolvedAudit {
  id: string;
  executorId: string | null;
  targetId: string | null;
}

async function resolveAuditEntry(
  guild: Guild,
  type: AuditLogEvent,
  targetId?: string
): Promise<ResolvedAudit | null> {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 5 });
    const now = Date.now();
    const recent = [...logs.entries.values()].filter(
      (entry) => now - entry.createdTimestamp <= AUDIT_LOOKBACK_MS
    );
    if (recent.length === 0) return null;
    const picked = (targetId ? recent.find((entry) => entry.targetId === targetId) : undefined) ?? recent[0];
    if (!picked) return null;
    return {
      id: picked.id,
      executorId: picked.executorId,
      targetId: picked.targetId,
    };
  } catch {
    return null;
  }
}

async function sendGuardLog(guild: Guild, logChannelId: string | undefined, title: string, lines: string[]): Promise<void> {
  if (!logChannelId) return;
  try {
    const ch = await guild.channels.fetch(logChannelId);
    if (!ch || !ch.isTextBased() || !('send' in ch)) return;
    const embed = new EmbedBuilder()
      .setColor(0xdc2626)
      .setTitle(`🛡️ Anti-Nuke Guard · ${title}`)
      .setDescription(lines.join('\n'))
      .setFooter({ text: 'Sat Organizasyon · Scrim Uyumlu Güvenlik Kalkanı' })
      .setTimestamp();
    await ch.send({ embeds: [embed] }).catch(() => undefined);
  } catch {
    // ignore log channel errors
  }
}

async function punishOffender(
  guild: Guild,
  client: Client,
  executorId: string,
  reason: string,
  extraLines: string[],
  onStoreChanged: () => void
): Promise<void> {
  const now = Date.now();
  const lastPunished = recentPunishments.get(executorId) ?? 0;
  if (now - lastPunished < PUNISH_COOLDOWN_MS) return;
  recentPunishments.set(executorId, now);

  const store = loadStore();
  const cfg = store.antiNuke;
  if (!cfg?.enabled || isExemptExecutor(guild, client, executorId, cfg)) return;

  const actionNotes: string[] = [];
  let executorTag = executorId;

  try {
    const member = await guild.members.fetch(executorId);
    executorTag = member.user.tag;

    const rolesToStrip = member.roles.cache.filter(
      (role) =>
        role.id !== guild.id &&
        role.editable &&
        DANGEROUS_PERMS.some((flag) => role.permissions.has(flag))
    );

    if (rolesToStrip.size > 0) {
      await member.roles.remove(rolesToStrip, `Anti-Nuke: ${reason}`).catch(() => undefined);
      actionNotes.push(`**Alınan Roller (${rolesToStrip.size}):** ${rolesToStrip.map((r) => `\`${r.name}\``).join(', ')}`);
    } else {
      actionNotes.push('**Alınan Roller:** Yönetilebilir tehlikeli rol bulunamadı (veya rol sırası üstte)');
    }

    if (cfg.punishment === 'kick') {
      if (member.kickable) {
        await member.kick(`Anti-Nuke: ${reason}`).catch(() => undefined);
        actionNotes.push('**Müdahale:** Sunucudan atıldı (Kick)');
      } else {
        actionNotes.push('**Müdahale:** Atılamadı (Kick yetkisi/hiyerarşisi yetersiz)');
      }
    } else if (cfg.punishment === 'strip_and_timeout') {
      if (member.moderatable) {
        await member.timeout(24 * 60 * 60 * 1000, `Anti-Nuke: ${reason}`).catch(() => undefined);
        actionNotes.push('**Müdahale:** Yetkiler söküldü + 24 Saat Timeout');
      } else {
        actionNotes.push('**Müdahale:** Yetkiler söküldü (Timeout uygulanamadı)');
      }
    } else {
      actionNotes.push('**Müdahale:** Yalnızca tehlikeli roller söküldü');
    }
  } catch {
    actionNotes.push('**Müdahale:** Üye sunucuda bulunamadı veya erişilemedi');
  }

  cfg.blockedCount = (cfg.blockedCount || 0) + 1;
  saveStore(store);
  onStoreChanged();

  await sendGuardLog(guild, cfg.logChannelId, reason, [
    `**İşlemi Yapan:** <@${executorId}> (\`${executorTag}\`)`,
    ...extraLines,
    ...actionNotes,
  ]);
}

let registered = false;

export function registerAntiNukeGuard(client: Client, onStoreChanged: () => void): void {
  if (registered) return;
  registered = true;

  // 1. Toplu Ban Koruması
  client.on('guildBanAdd', async (ban) => {
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled) return;

    const entry = await resolveAuditEntry(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
    if (!entry?.executorId || !markAuditSeen(entry.id)) return;
    if (isExemptExecutor(ban.guild, client, entry.executorId, cfg)) return;

    const hit = recordAndCheckThreshold(`ban:${ban.guild.id}:${entry.executorId}`, cfg.maxBansPerMinute);
    if (hit > 0) {
      await punishOffender(
        ban.guild,
        client,
        entry.executorId,
        'Toplu Ban Saldırısı Engellendi',
        [`**Tespit:** 60 saniye içinde **${hit}** ban işlemi (Limit: ${cfg.maxBansPerMinute})`],
        onStoreChanged
      );
    }
  });

  // 2. Toplu Kick Koruması
  client.on('guildMemberRemove', async (member) => {
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled) return;

    const entry = await resolveAuditEntry(member.guild, AuditLogEvent.MemberKick, member.id);
    if (!entry || entry.targetId !== member.id || !entry.executorId || !markAuditSeen(entry.id)) return;
    if (isExemptExecutor(member.guild, client, entry.executorId, cfg)) return;

    const hit = recordAndCheckThreshold(`kick:${member.guild.id}:${entry.executorId}`, cfg.maxKicksPerMinute);
    if (hit > 0) {
      await punishOffender(
        member.guild,
        client,
        entry.executorId,
        'Toplu Kick Saldırısı Engellendi',
        [`**Tespit:** 60 saniye içinde **${hit}** kick işlemi (Limit: ${cfg.maxKicksPerMinute})`],
        onStoreChanged
      );
    }
  });

  // 3. Scrim-Uyumlu Kanal Silme Koruması (Ses kanalı oluşturmaya dokunmaz; ses silme limiti ayrıdır)
  client.on('channelDelete', async (channel) => {
    if (!('guild' in channel) || !channel.guild) return;
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled) return;

    const entry = await resolveAuditEntry(channel.guild, AuditLogEvent.ChannelDelete, channel.id);
    if (!entry?.executorId || !markAuditSeen(entry.id)) return;
    if (isExemptExecutor(channel.guild, client, entry.executorId, cfg)) return;

    const isVoice =
      channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice;

    if (isVoice && cfg.allowOrganizerVoiceChannels) {
      const hit = recordAndCheckThreshold(
        `del_voice:${channel.guild.id}:${entry.executorId}`,
        cfg.maxVoiceChannelDeletesPerMinute
      );
      if (hit > 0) {
        await punishOffender(
          channel.guild,
          client,
          entry.executorId,
          'Aşırı Ses Kanalı Silme Engellendi',
          [
            `**Kanal:** #${channel.name} (Ses)`,
            `**Tespit:** 60 saniyede **${hit}** ses kanalı silme (Organizatör Limiti: ${cfg.maxVoiceChannelDeletesPerMinute})`,
          ],
          onStoreChanged
        );
      }
      return;
    }

    const limit = isVoice ? cfg.maxVoiceChannelDeletesPerMinute : cfg.maxTextChannelDeletesPerMinute;
    const hit = recordAndCheckThreshold(`del_text:${channel.guild.id}:${entry.executorId}`, limit);
    if (hit > 0) {
      await punishOffender(
        channel.guild,
        client,
        entry.executorId,
        'Toplu Kanal / Kategori Silme Engellendi',
        [
          `**Son Kanal:** #${channel.name}`,
          `**Tespit:** 60 saniye içinde **${hit}** kanal silme (Limit: ${limit})`,
        ],
        onStoreChanged
      );
    }
  });

  // 4. Rol Silme Koruması
  client.on('roleDelete', async (role) => {
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled) return;

    const entry = await resolveAuditEntry(role.guild, AuditLogEvent.RoleDelete, role.id);
    if (!entry?.executorId || !markAuditSeen(entry.id)) return;
    if (isExemptExecutor(role.guild, client, entry.executorId, cfg)) return;

    const hit = recordAndCheckThreshold(`del_role:${role.guild.id}:${entry.executorId}`, cfg.maxRoleDeletesPerMinute);
    if (hit > 0) {
      await punishOffender(
        role.guild,
        client,
        entry.executorId,
        'Toplu Rol Silme Saldırısı Engellendi',
        [
          `**Silinen Rol:** \`${role.name}\``,
          `**Tespit:** 60 saniye içinde **${hit}** rol silme (Limit: ${cfg.maxRoleDeletesPerMinute})`,
        ],
        onStoreChanged
      );
    }
  });

  // 5. İzinsiz Bot / Uygulama Ekleme Engeli
  client.on('guildMemberAdd', async (member) => {
    if (!member.user.bot) return;
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled || !cfg.blockUnauthorizedBots) return;

    const entry = await resolveAuditEntry(member.guild, AuditLogEvent.BotAdd, member.id);
    const executorId = entry?.targetId === member.id ? entry.executorId ?? undefined : entry?.executorId ?? undefined;
    if (executorId && isExemptExecutor(member.guild, client, executorId, cfg)) return;

    let botAction = 'Bot uzaklaştırılamadı';
    if (member.bannable) {
      await member.ban({ reason: 'Anti-Nuke: İzinsiz bot ekleme engeli' }).catch(() => undefined);
      botAction = 'Yeni eklenen bot anında banlandı';
    } else if (member.kickable) {
      await member.kick('Anti-Nuke: İzinsiz bot ekleme engeli').catch(() => undefined);
      botAction = 'Yeni eklenen bot anında atıldı';
    }

    if (executorId) {
      await punishOffender(
        member.guild,
        client,
        executorId,
        'İzinsiz Bot / Uygulama Ekleme Engellendi',
        [
          `**Eklenen Bot:** <@${member.id}> (\`${member.user.tag}\`)`,
          `**Bot İşlemi:** ${botAction}`,
        ],
        onStoreChanged
      );
    } else {
      cfg.blockedCount = (cfg.blockedCount || 0) + 1;
      saveStore(store);
      onStoreChanged();
      await sendGuardLog(member.guild, cfg.logChannelId, 'İzinsiz Bot Ekleme Engellendi', [
        `**Eklenen Bot:** <@${member.id}> (\`${member.user.tag}\`)`,
        `**Bot İşlemi:** ${botAction}`,
        '**Ekleyen:** Audit Log üzerinden doğrulanamadı',
      ]);
    }
  });

  // 6. İzinsiz Webhook Oluşturma Koruması
  client.on('webhooksUpdate', async (channel) => {
    const guild = channel.guild;
    const store = loadStore();
    const cfg = store.antiNuke;
    if (!cfg?.enabled || !cfg.blockUnauthorizedWebhooks) return;

    const entry = await resolveAuditEntry(guild, AuditLogEvent.WebhookCreate);
    if (!entry?.executorId || !markAuditSeen(entry.id)) return;
    if (isExemptExecutor(guild, client, entry.executorId, cfg)) return;

    const hit = recordAndCheckThreshold(`webhook:${guild.id}:${entry.executorId}`, 2);
    if (hit > 0) {
      let deletedWebhooks = 0;
      if ('fetchWebhooks' in channel) {
        try {
          const hooks = await channel.fetchWebhooks();
          for (const hook of hooks.values()) {
            if (hook.owner?.id === entry.executorId) {
              await hook.delete('Anti-Nuke: İzinsiz webhook spam engeli').catch(() => undefined);
              deletedWebhooks++;
            }
          }
        } catch {
          // ignore webhook cleanup errors
        }
      }

      await punishOffender(
        guild,
        client,
        entry.executorId,
        'İzinsiz Webhook Spamı Engellendi',
        [
          `**Kanal:** <#${channel.id}>`,
          `**Tespit:** 60 saniyede **${hit}** webhook oluşturma · **Silinen Webhook:** ${deletedWebhooks}`,
        ],
        onStoreChanged
      );
    }
  });
}
