import { normalizeMatchTeams, validateMatch } from './scoring.js';
import type { MatchRecord } from './types.js';

interface DemoSeed {
  mapName: string;
  teams: Array<{ rank: number; teamName: string; kills: number }>;
}

const DEMO_MATCHES: Record<number, DemoSeed> = {
  // Gerçek SAT maçından (assets/samples/image.png..image6.png) çıkarılmış 18 takımlık örnek
  1: {
    mapName: 'Erangel',
    teams: [
      { rank: 1, teamName: 'NEVER', kills: 10 },
      { rank: 2, teamName: 'HACK', kills: 1 },
      { rank: 3, teamName: 'BHF', kills: 1 },
      { rank: 4, teamName: 'FBI', kills: 10 },
      { rank: 5, teamName: 'OMG', kills: 3 },
      { rank: 6, teamName: 'ALT', kills: 0 },
      { rank: 7, teamName: 'PSH', kills: 6 },
      { rank: 8, teamName: 'FURY', kills: 5 },
      { rank: 9, teamName: 'NT FURY', kills: 0 },
      { rank: 10, teamName: 'PEEK9', kills: 4 },
      { rank: 11, teamName: 'Vx7', kills: 4 },
      { rank: 12, teamName: 'RS', kills: 0 },
      { rank: 13, teamName: 'NT', kills: 4 },
      { rank: 14, teamName: 'N7', kills: 0 },
      { rank: 15, teamName: 'TR', kills: 4 },
      { rank: 16, teamName: 'NATO', kills: 1 },
      { rank: 17, teamName: 'BYZ', kills: 0 },
      { rank: 18, teamName: 'LS', kills: 0 },
    ],
  },
  2: {
    mapName: 'Miramar',
    teams: [
      { rank: 1, teamName: 'FBI', kills: 11 },
      { rank: 2, teamName: 'FURY', kills: 7 },
      { rank: 3, teamName: 'NEVER', kills: 6 },
      { rank: 4, teamName: 'PEEK9', kills: 5 },
      { rank: 5, teamName: 'HACK', kills: 4 },
      { rank: 6, teamName: 'PSH', kills: 3 },
      { rank: 7, teamName: 'Vx7', kills: 5 },
      { rank: 8, teamName: 'OMG', kills: 2 },
      { rank: 9, teamName: 'BHF', kills: 3 },
      { rank: 10, teamName: 'NATO', kills: 4 },
      { rank: 11, teamName: 'TR', kills: 2 },
      { rank: 12, teamName: 'ALT', kills: 1 },
      { rank: 13, teamName: 'RS', kills: 2 },
      { rank: 14, teamName: 'NT', kills: 1 },
      { rank: 15, teamName: 'BYZ', kills: 2 },
      { rank: 16, teamName: 'N7', kills: 1 },
      { rank: 17, teamName: 'NT FURY', kills: 0 },
      { rank: 18, teamName: 'LS', kills: 0 },
    ],
  },
  3: {
    mapName: 'Sanhok',
    teams: [
      { rank: 1, teamName: 'PSH', kills: 9 },
      { rank: 2, teamName: 'NEVER', kills: 8 },
      { rank: 3, teamName: 'Vx7', kills: 6 },
      { rank: 4, teamName: 'HACK', kills: 5 },
      { rank: 5, teamName: 'FURY', kills: 6 },
      { rank: 6, teamName: 'FBI', kills: 4 },
      { rank: 7, teamName: 'OMG', kills: 4 },
      { rank: 8, teamName: 'PEEK9', kills: 3 },
      { rank: 9, teamName: 'TR', kills: 5 },
      { rank: 10, teamName: 'BHF', kills: 2 },
      { rank: 11, teamName: 'NT', kills: 3 },
      { rank: 12, teamName: 'NATO', kills: 2 },
      { rank: 13, teamName: 'BYZ', kills: 1 },
      { rank: 14, teamName: 'ALT', kills: 2 },
      { rank: 15, teamName: 'RS', kills: 1 },
      { rank: 16, teamName: 'LS', kills: 2 },
      { rank: 17, teamName: 'N7', kills: 0 },
      { rank: 18, teamName: 'NT FURY', kills: 0 },
    ],
  },
  4: {
    mapName: 'Erangel',
    teams: [
      { rank: 1, teamName: 'FURY', kills: 12 },
      { rank: 2, teamName: 'FBI', kills: 8 },
      { rank: 3, teamName: 'HACK', kills: 7 },
      { rank: 4, teamName: 'NEVER', kills: 5 },
      { rank: 5, teamName: 'PEEK9', kills: 6 },
      { rank: 6, teamName: 'BHF', kills: 4 },
      { rank: 7, teamName: 'OMG', kills: 3 },
      { rank: 8, teamName: 'PSH', kills: 4 },
      { rank: 9, teamName: 'Vx7', kills: 2 },
      { rank: 10, teamName: 'NT', kills: 3 },
      { rank: 11, teamName: 'NATO', kills: 2 },
      { rank: 12, teamName: 'TR', kills: 2 },
      { rank: 13, teamName: 'ALT', kills: 1 },
      { rank: 14, teamName: 'RS', kills: 2 },
      { rank: 15, teamName: 'LS', kills: 1 },
      { rank: 16, teamName: 'BYZ', kills: 1 },
      { rank: 17, teamName: 'N7', kills: 0 },
      { rank: 18, teamName: 'NT FURY', kills: 1 },
    ],
  },
};

export function getDemoMatch(matchNumber: number): MatchRecord {
  const clamped = Math.min(4, Math.max(1, Math.trunc(matchNumber) || 1));
  const seed = DEMO_MATCHES[clamped] ?? DEMO_MATCHES[1];
  const teams = normalizeMatchTeams(seed.teams);
  const warnings = validateMatch(teams);

  return {
    matchNumber: clamped,
    mapName: seed.mapName,
    teams,
    warnings,
    createdAt: new Date().toISOString(),
  };
}
