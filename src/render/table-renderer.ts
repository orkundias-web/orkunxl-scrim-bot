import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { findTeamLogoPath } from '../core/store.js';

export type StandingsTemplateId =
  | 'livescore_purple'
  | 'livescore_turquoise'
  | 'result_red'
  | 'result_red_v2';

export interface StandingRow {
  position: number;
  teamName: string;
  wwcd: number;
  killPoints: number;
  placementPoints: number;
  totalPoints: number;
  logoPath?: string;
}

export type SlotTemplateId = 'slot_red' | 'slot_red_v2';
export type RenderImageFormat = 'png' | 'webp' | 'jpeg';

export interface SlotEntry {
  slotNumber: number; // 3..22 rendered on image
  teamName: string;
  logoPath?: string;
}

export interface RenderStandingsOptions {
  template: StandingsTemplateId;
  subtitle?: string;
  format?: RenderImageFormat;
}

interface ColumnLayout {
  teamX1: number;
  teamX2: number;
  wwcdX: number;
  killX: number;
  placeX: number;
  totalX: number;
}

interface TemplateLayout {
  file: string;
  rowsY: number[];
  left: ColumnLayout;
  right: ColumnLayout;
  logoLeftX?: number;
  logoRightX?: number;
  logoSize?: number;
  teamFontSize: number;
  minTeamFontSize: number;
  numFontSize: number;
  colors: {
    team: string;
    wwcd: string;
    kill: string;
    place: string;
    total: string;
    accent: string;
  };
  subtitleBadge: {
    x: number;
    y: number;
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATES_DIR = path.resolve(__dirname, '..', '..', 'assets', 'templates');

const RESULT_ROWS_Y = [279, 347, 415, 484, 552, 620, 688, 756, 825];
const LIVESCORE_ROWS_Y = [345, 405, 465, 525, 584, 644, 704, 763, 823];
const SLOT_ROWS_Y = [261, 327, 394, 461, 527, 594, 660, 726, 793, 860];

const TEMPLATE_LAYOUTS: Record<StandingsTemplateId, TemplateLayout> = {
  result_red: {
    file: 'SAT Organization Result.jpg',
    rowsY: RESULT_ROWS_Y,
    left: {
      teamX1: 277,
      teamX2: 516,
      wwcdX: 577,
      killX: 681,
      placeX: 784,
      totalX: 886,
    },
    right: {
      teamX1: 1096,
      teamX2: 1336,
      wwcdX: 1397,
      killX: 1500,
      placeX: 1603,
      totalX: 1706,
    },
    logoLeftX: 242,
    logoRightX: 1062,
    logoSize: 44,
    teamFontSize: 24,
    minTeamFontSize: 14,
    numFontSize: 26,
    colors: {
      team: '#111111',
      wwcd: '#111111',
      kill: '#FFFFFF',
      place: '#111111',
      total: '#FFFFFF',
      accent: '#D92626',
    },
    subtitleBadge: { x: 960, y: 185 },
  },
  result_red_v2: {
    file: 'SAT Organization Result_v2.jpg',
    rowsY: RESULT_ROWS_Y,
    left: {
      teamX1: 209,
      teamX2: 516,
      wwcdX: 577,
      killX: 681,
      placeX: 784,
      totalX: 886,
    },
    right: {
      teamX1: 1034,
      teamX2: 1336,
      wwcdX: 1397,
      killX: 1500,
      placeX: 1603,
      totalX: 1706,
    },
    teamFontSize: 25,
    minTeamFontSize: 15,
    numFontSize: 26,
    colors: {
      team: '#111111',
      wwcd: '#111111',
      kill: '#FFFFFF',
      place: '#111111',
      total: '#FFFFFF',
      accent: '#D92626',
    },
    subtitleBadge: { x: 960, y: 185 },
  },
  livescore_purple: {
    file: 'SAT Organization Result_LiveScore.jpg',
    rowsY: LIVESCORE_ROWS_Y,
    left: {
      teamX1: 312,
      teamX2: 565,
      wwcdX: 614,
      killX: 707,
      placeX: 800,
      totalX: 889,
    },
    right: {
      teamX1: 1135,
      teamX2: 1388,
      wwcdX: 1437,
      killX: 1530,
      placeX: 1623,
      totalX: 1712,
    },
    logoLeftX: 280,
    logoRightX: 1103,
    logoSize: 40,
    teamFontSize: 20,
    minTeamFontSize: 13,
    numFontSize: 21,
    colors: {
      team: '#111111',
      wwcd: '#FFFFFF',
      kill: '#111111',
      place: '#FFFFFF',
      total: '#111111',
      accent: '#8B3DFF',
    },
    subtitleBadge: { x: 960, y: 235 },
  },
  livescore_turquoise: {
    file: 'SAT Organization Result_LiveScore_2.jpg',
    rowsY: LIVESCORE_ROWS_Y,
    left: {
      teamX1: 312,
      teamX2: 565,
      wwcdX: 614,
      killX: 707,
      placeX: 800,
      totalX: 889,
    },
    right: {
      teamX1: 1135,
      teamX2: 1388,
      wwcdX: 1437,
      killX: 1530,
      placeX: 1623,
      totalX: 1712,
    },
    logoLeftX: 280,
    logoRightX: 1103,
    logoSize: 40,
    teamFontSize: 20,
    minTeamFontSize: 13,
    numFontSize: 21,
    colors: {
      team: '#111111',
      wwcd: '#0B161C',
      kill: '#111111',
      place: '#0B161C',
      total: '#111111',
      accent: '#18D2C0',
    },
    subtitleBadge: { x: 960, y: 235 },
  },
};

const FONT_FAMILY = 'Impact, "Segoe UI", Arial, sans-serif';

function fitText(
  ctx: SKRSContext2D,
  rawText: string,
  maxWidth: number,
  maxFontSize: number,
  minFontSize: number,
  weight: '700' | '800' = '800'
): { text: string; fontSize: number } {
  const clean = rawText.trim().toUpperCase();
  let fontSize = maxFontSize;

  while (fontSize > minFontSize) {
    ctx.font = `${weight} ${fontSize}px ${FONT_FAMILY}`;
    if (ctx.measureText(clean).width <= maxWidth) {
      return { text: clean, fontSize };
    }
    fontSize -= 1;
  }

  ctx.font = `${weight} ${minFontSize}px ${FONT_FAMILY}`;
  if (ctx.measureText(clean).width <= maxWidth) {
    return { text: clean, fontSize: minFontSize };
  }

  let truncated = clean;
  while (truncated.length > 1 && ctx.measureText(`${truncated}…`).width > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return { text: `${truncated}…`, fontSize: minFontSize };
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawSubtitleBadge(
  ctx: SKRSContext2D,
  subtitle: string,
  centerX: number,
  centerY: number,
  accentColor: string
): void {
  const label = subtitle.trim().toUpperCase();
  if (!label) return;

  ctx.save();
  ctx.font = `800 20px ${FONT_FAMILY}`;
  const textWidth = ctx.measureText(label).width;
  const padX = 22;
  const badgeW = textWidth + padX * 2;
  const badgeH = 36;
  const x = Math.round(centerX - badgeW / 2);
  const y = Math.round(centerY - badgeH / 2);

  drawRoundedRect(ctx, x, y, badgeW, badgeH, 10);
  ctx.fillStyle = 'rgba(10, 12, 18, 0.86)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = accentColor;
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, centerX, centerY + 1);
  ctx.restore();
}

async function drawContainLogo(
  ctx: SKRSContext2D,
  logoPath: string | undefined,
  centerX: number,
  centerY: number,
  boxSize: number
): Promise<void> {
  if (!logoPath) return;
  try {
    const img = await loadImage(logoPath);
    if (!img.width || !img.height) return;
    const scale = Math.min(boxSize / img.width, boxSize / img.height);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    ctx.drawImage(img, Math.round(centerX - w / 2), Math.round(centerY - h / 2), w, h);
  } catch {
    // Ignore unreadable/corrupt logo file so rendering never fails
  }
}

export async function renderStandingsPng(
  standings: StandingRow[],
  options: RenderStandingsOptions
): Promise<Buffer> {
  const layout = TEMPLATE_LAYOUTS[options.template];
  if (!layout) {
    throw new Error(`Unknown standings template: ${String(options.template)}`);
  }

  const templatePath = path.join(TEMPLATES_DIR, layout.file);
  const bg = await loadImage(templatePath);

  const canvas = createCanvas(bg.width, bg.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bg, 0, 0, bg.width, bg.height);

  const sorted = [...standings]
    .sort((a, b) => a.position - b.position)
    .slice(0, 18);

  ctx.textBaseline = 'middle';

  for (let i = 0; i < sorted.length; i++) {
    const row = sorted[i];
    const isRight = i >= 9;
    const rowIndex = isRight ? i - 9 : i;
    const y = layout.rowsY[rowIndex];
    const col = isRight ? layout.right : layout.left;

    // Optional team logo (inside black box on result_red)
    const logoCenterX = isRight ? layout.logoRightX : layout.logoLeftX;
    if (logoCenterX && layout.logoSize) {
      const resolvedLogo = row.logoPath ?? findTeamLogoPath(row.teamName);
      await drawContainLogo(ctx, resolvedLogo, logoCenterX, y, layout.logoSize);
    }

    // TEAM NAME (left-aligned with 12px inner padding)
    const padX = 12;
    const maxTeamWidth = col.teamX2 - col.teamX1 - padX * 2;
    const fitted = fitText(
      ctx,
      row.teamName,
      maxTeamWidth,
      layout.teamFontSize,
      layout.minTeamFontSize,
      '800'
    );
    ctx.font = `800 ${fitted.fontSize}px ${FONT_FAMILY}`;
    ctx.fillStyle = layout.colors.team;
    ctx.textAlign = 'left';
    ctx.fillText(fitted.text, col.teamX1 + padX, y + 1);

    // Numeric columns (centered)
    ctx.font = `800 ${layout.numFontSize}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';

    ctx.fillStyle = layout.colors.wwcd;
    ctx.fillText(String(row.wwcd), col.wwcdX, y + 1);

    ctx.fillStyle = layout.colors.kill;
    ctx.fillText(String(row.killPoints), col.killX, y + 1);

    ctx.fillStyle = layout.colors.place;
    ctx.fillText(String(row.placementPoints), col.placeX, y + 1);

    ctx.fillStyle = layout.colors.total;
    ctx.fillText(String(row.totalPoints), col.totalX, y + 1);
  }

  if (options.subtitle) {
    drawSubtitleBadge(
      ctx,
      options.subtitle,
      layout.subtitleBadge.x,
      layout.subtitleBadge.y,
      layout.colors.accent
    );
  }

  if (options.format === 'webp') return canvas.toBuffer('image/webp', 90);
  if (options.format === 'jpeg') return canvas.toBuffer('image/jpeg', 90);
  return canvas.toBuffer('image/png');
}

export async function renderSlotListPng(
  slots: SlotEntry[],
  options: { template: SlotTemplateId; subtitle?: string; format?: RenderImageFormat }
): Promise<Buffer> {
  const isWithLogo = options.template === 'slot_red';
  const file = isWithLogo ? 'SAT Organization Slot.jpg' : 'SAT Organization Slot_2.jpg';
  const bg = await loadImage(path.join(TEMPLATES_DIR, file));

  const canvas = createCanvas(bg.width, bg.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bg, 0, 0, bg.width, bg.height);
  ctx.textBaseline = 'middle';

  const slotMap = new Map<number, SlotEntry>();
  for (const s of slots) {
    if (s.slotNumber >= 3 && s.slotNumber <= 22 && s.teamName.trim()) {
      slotMap.set(s.slotNumber, s);
    }
  }

  for (let slotNum = 3; slotNum <= 22; slotNum++) {
    const entry = slotMap.get(slotNum);
    if (!entry) continue;

    const isRight = slotNum >= 13;
    const rowIndex = isRight ? slotNum - 13 : slotNum - 3;
    const y = SLOT_ROWS_Y[rowIndex];

    if (isWithLogo) {
      const logoCenterX = isRight ? 1108 : 614;
      const resolvedLogo = entry.logoPath ?? findTeamLogoPath(entry.teamName);
      await drawContainLogo(ctx, resolvedLogo, logoCenterX, y, 42);
    }

    const x1 = isWithLogo ? (isRight ? 1142 : 648) : (isRight ? 1094 : 600);
    const x2 = isRight ? 1408 : 914;
    const padX = 12;
    const fitted = fitText(ctx, entry.teamName, x2 - x1 - padX * 2, 24, 14, '800');
    ctx.font = `800 ${fitted.fontSize}px ${FONT_FAMILY}`;
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'left';
    ctx.fillText(fitted.text, x1 + padX, y + 1);
  }

  if (options.subtitle) {
    drawSubtitleBadge(ctx, options.subtitle, 960, 178, '#D92626');
  }

  if (options.format === 'webp') return canvas.toBuffer('image/webp', 90);
  if (options.format === 'jpeg') return canvas.toBuffer('image/jpeg', 90);
  return canvas.toBuffer('image/png');
}
