export interface PlayerKill {
  name: string;
  kills: number;
}

export interface TeamMatchResult {
  rank: number;
  teamName: string;
  kills: number;
  placementPoints: number;
  totalPoints: number;
  wwcd: number;
  players?: PlayerKill[];
  confidence?: number;
  warning?: string;
}

export interface MatchRecord {
  matchNumber: number; // 1..4
  mapName: string;
  teams: TeamMatchResult[];
  warnings: string[];
  createdAt: string;
}

export interface StandingRow {
  position: number; // 1..18+
  teamName: string;
  wwcd: number;
  killPoints: number;
  placementPoints: number;
  totalPoints: number;
  matchesPlayed: number;
}

export type TemplateType =
  | 'livescore_purple'
  | 'livescore_turquoise'
  | 'result_red'
  | 'result_red_v2'
  | 'slot_red'
  | 'slot_red_v2';
