import type { MatchRecord, StandingRow, TeamMatchResult } from './types.js';

const PLACEMENT_POINTS_TABLE: Record<number, number> = {
  1: 15,
  2: 12,
  3: 10,
  4: 8,
  5: 6,
  6: 4,
  7: 2,
  8: 1,
  9: 1,
  10: 1,
  11: 1,
  12: 1,
};

/**
 * Resmi SAT puanlama sistemi:
 * 1.=15, 2.=12, 3.=10, 4.=8, 5.=6, 6.=4, 7.=2, 8.-12.=1, 13.+=0
 */
export function getPlacementPoints(rank: number): number {
  const normalizedRank = Math.trunc(rank);
  if (!Number.isFinite(normalizedRank) || normalizedRank < 1) {
    return 0;
  }
  return PLACEMENT_POINTS_TABLE[normalizedRank] ?? 0;
}

export interface RawTeamMatchInput {
  rank: number;
  teamName: string;
  kills: number;
  placementPoints?: number;
  totalPoints?: number;
  wwcd?: number;
  players?: TeamMatchResult['players'];
  confidence?: number;
  warning?: string;
}

/**
 * Her takımın placementPoints, totalPoints ve wwcd (rank===1 ? 1 : 0)
 * değerlerini resmi SAT kurallarına göre hesaplar ve rank'a göre sıralar.
 */
export function normalizeMatchTeams(teams: RawTeamMatchInput[]): TeamMatchResult[] {
  return teams
    .map((team): TeamMatchResult => {
      const rank = Math.max(1, Math.trunc(Number(team.rank) || 0));
      const kills = Math.max(0, Math.trunc(Number(team.kills) || 0));
      const placementPoints = getPlacementPoints(rank);
      const totalPoints = placementPoints + kills;
      const wwcd = rank === 1 ? 1 : 0;

      const normalized: TeamMatchResult = {
        rank,
        teamName: (team.teamName || '').trim() || `TEAM #${rank}`,
        kills,
        placementPoints,
        totalPoints,
        wwcd,
      };

      if (team.players && team.players.length > 0) {
        normalized.players = team.players.map((p) => ({
          name: (p.name || '').trim(),
          kills: Math.max(0, Math.trunc(Number(p.kills) || 0)),
        }));
      }
      if (typeof team.confidence === 'number' && Number.isFinite(team.confidence)) {
        normalized.confidence = team.confidence;
      }
      if (team.warning) {
        normalized.warning = team.warning;
      }

      return normalized;
    })
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
      return b.kills - a.kills;
    });
}

/**
 * NFKC normalizasyonu + aksan temizleme + dekoratif PUBG sembollerini
 * (丶, ๛, 『』, ★, ¹ vb.) temizleyerek küçük harf karşılaştırma iskeleti üretir.
 */
export function normalizeUnicodeSkeleton(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFKC')
    // Türkçe büyük/küçük I/İ/ı uyumu
    .replace(/İ/g, 'I')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    // Birleşik aksan işaretlerini kaldır
    .replace(/[\u0300-\u036f]/g, '')
    // Yaygın dekoratif PUBG/espor sembolleri ve üst simgeler
    .replace(/[丶๛『』「」【】★☆✦✧✪✫✬✭✮✯ツメ×•·°ºª¹²³⁴⁵⁶⁷⁸⁹⁰†‡§¶⚡🔥💀👑♠♣♥♦]/gu, '')
    .toLowerCase()
    // Yalnızca temel harf ve rakamları koru
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Birden fazla maçı kümülatif puan tablosuna dönüştürür.
 * Eşitlik bozma sırası:
 * totalPoints DESC > wwcd DESC > killPoints DESC > placementPoints DESC > teamName ASC
 */
export function aggregateStandings(matches: MatchRecord[]): StandingRow[] {
  const map = new Map<
    string,
    {
      teamName: string;
      wwcd: number;
      killPoints: number;
      placementPoints: number;
      totalPoints: number;
      matchesPlayed: number;
    }
  >();

  for (const match of matches) {
    const normalizedTeams = normalizeMatchTeams(match.teams);
    const seenInMatch = new Set<string>();

    for (const team of normalizedTeams) {
      const key = normalizeUnicodeSkeleton(team.teamName) || team.teamName.trim().toLowerCase();
      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          teamName: team.teamName,
          wwcd: team.wwcd,
          killPoints: team.kills,
          placementPoints: team.placementPoints,
          totalPoints: team.totalPoints,
          matchesPlayed: 1,
        });
        seenInMatch.add(key);
      } else {
        existing.wwcd += team.wwcd;
        existing.killPoints += team.kills;
        existing.placementPoints += team.placementPoints;
        existing.totalPoints += team.totalPoints;
        if (!seenInMatch.has(key)) {
          existing.matchesPlayed += 1;
          seenInMatch.add(key);
        }
      }
    }
  }

  const rows = Array.from(map.values()).sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.wwcd !== a.wwcd) return b.wwcd - a.wwcd;
    if (b.killPoints !== a.killPoints) return b.killPoints - a.killPoints;
    if (b.placementPoints !== a.placementPoints) return b.placementPoints - a.placementPoints;
    return a.teamName.localeCompare(b.teamName, 'tr');
  });

  return rows.map((row, index) => ({
    position: index + 1,
    ...row,
  }));
}

/**
 * Maç sonuçlarında rank tekrarı, eksik rank ve toplam kill tutarlılığı
 * kontrollerini çalıştırarak Türkçe uyarı listesi döndürür.
 */
export function validateMatch(teams: TeamMatchResult[]): string[] {
  const warnings: string[] = [];

  if (!teams || teams.length === 0) {
    warnings.push('Maçta hiç takım sonucu bulunamadı.');
    return warnings;
  }

  const rankCounts = new Map<number, number>();
  let totalKills = 0;

  for (const team of teams) {
    rankCounts.set(team.rank, (rankCounts.get(team.rank) ?? 0) + 1);
    totalKills += team.kills;

    if (team.kills < 0) {
      warnings.push(`#${team.rank} ${team.teamName} için negatif kill değeri tespit edildi (${team.kills}).`);
    }

    if (team.players && team.players.length > 0) {
      const playerKillSum = team.players.reduce((sum, p) => sum + p.kills, 0);
      if (playerKillSum !== team.kills) {
        warnings.push(
          `#${team.rank} ${team.teamName}: oyuncu kill toplamı (${playerKillSum}) takım kill değeriyle (${team.kills}) uyuşmuyor.`,
        );
      }
    }
  }

  const duplicateRanks = Array.from(rankCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([rank]) => rank)
    .sort((a, b) => a - b);

  if (duplicateRanks.length > 0) {
    warnings.push(`Tekrar eden sıralama (rank) tespit edildi: #${duplicateRanks.join(', #')}.`);
  }

  const maxRank = Math.max(...Array.from(rankCounts.keys()));
  const expectedMax = Math.max(maxRank, teams.length);
  const missingRanks: number[] = [];
  for (let r = 1; r <= expectedMax; r += 1) {
    if (!rankCounts.has(r)) {
      missingRanks.push(r);
    }
  }

  if (missingRanks.length > 0) {
    warnings.push(`Eksik sıralama (rank) tespit edildi: #${missingRanks.join(', #')}.`);
  }

  // 18 takımlı 4'er kişilik PUBG Mobile lobisinde maksimum teorik kill ~71 (100 kişilik lobide ~99)
  const maxTheoreticalKills = Math.max(teams.length * 4 - 1, 99);
  if (totalKills === 0) {
    warnings.push('Maçtaki toplam kill sayısı 0 görünüyor; ekran görüntüsü okumasını kontrol edin.');
  } else if (totalKills > maxTheoreticalKills) {
    warnings.push(
      `Toplam kill sayısı (${totalKills}) beklenen lobi üst sınırını (${maxTheoreticalKills}) aşıyor.`,
    );
  }

  return warnings;
}
