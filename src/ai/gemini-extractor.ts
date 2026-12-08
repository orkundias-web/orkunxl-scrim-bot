import { GoogleGenAI } from '@google/genai';
import {
  normalizeMatchTeams,
  normalizeUnicodeSkeleton,
  validateMatch,
  type RawTeamMatchInput,
} from '../core/scoring.js';
import type { TeamMatchResult } from '../core/types.js';

interface ExtractedPayload {
  teams?: Array<{
    rank?: number;
    teamName?: string;
    kills?: number;
    players?: Array<{ name?: string; kills?: number }>;
    confidence?: number;
    warning?: string;
  }>;
  warnings?: string[];
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function matchRosterName(teamName: string, rosterNames?: string[]): string {
  if (!rosterNames || rosterNames.length === 0) return teamName;
  const targetSkeleton = normalizeUnicodeSkeleton(teamName);
  if (!targetSkeleton) return teamName;

  for (const candidate of rosterNames) {
    const candidateSkeleton = normalizeUnicodeSkeleton(candidate);
    if (candidateSkeleton && candidateSkeleton === targetSkeleton) {
      return candidate;
    }
  }
  return teamName;
}

function deduplicateByRank(items: RawTeamMatchInput[]): RawTeamMatchInput[] {
  const byRank = new Map<number, RawTeamMatchInput>();

  for (const item of items) {
    const rank = Math.trunc(Number(item.rank) || 0);
    if (rank < 1) continue;

    const existing = byRank.get(rank);
    if (!existing) {
      byRank.set(rank, { ...item, rank });
      continue;
    }

    const existingScore =
      (existing.confidence ?? 0.5) * 10 +
      (existing.players?.length ?? 0) +
      (existing.kills > 0 ? 1 : 0);
    const nextScore =
      (item.confidence ?? 0.5) * 10 +
      (item.players?.length ?? 0) +
      (item.kills > 0 ? 1 : 0);

    if (nextScore > existingScore) {
      byRank.set(rank, { ...item, rank });
    }
  }

  return Array.from(byRank.values());
}

export async function extractMatchFromScreenshots(
  files: Array<{ buffer: Buffer; mimeType: string }>,
  rosterNames?: string[],
): Promise<{ teams: TeamMatchResult[]; warnings: string[]; modelUsed: string }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY ortam değişkeni tanımlı değil. Ekran görüntüsünden otomatik skor çıkarmak için .env dosyasına geçerli bir Gemini API anahtarı ekleyin.',
    );
  }

  if (!files || files.length === 0) {
    throw new Error('En az bir ekran görüntüsü yüklenmelidir.');
  }

  const modelUsed = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const ai = new GoogleGenAI({ apiKey });

  const rosterHint =
    rosterNames && rosterNames.length > 0
      ? `\nBilinen lobi takım listesi (mümkünse bu adlarla eşleştir): ${rosterNames.join(', ')}`
      : '';

  const prompt = `Sen PUBG Mobile / Emulator (SAT Organization) maç sonu skor tablosu okuma uzmanısın.
Sana aynı maçın kaydırılmış (scroll edilmiş) sonuç ekranı görüntüleri veriliyor.

Kurallar:
1. Tüm görüntülerdeki takım sıralamalarını (rank 1..18+), takım adlarını (klan etiketi / ortak prefix), toplam takım kill sayısını ve okunabiliyorsa oyuncu bazlı kill dağılımını çıkar.
2. PUBG Mobile sonuç ekranında sol sütundaki #1 ve #2 satırları (veya kaydırma bindirmeleri) birden fazla görüntüde tekrar edebilir. Aynı rank satırlarını tekilleştir; her rank yalnızca bir kez yer alsın.
3. Oyuncu adlarındaki ortak klan etiketinden temiz takım adını belirle (ör. "neverKOMAGENE" -> "NEVER", "HACK丶Ali" -> "HACK").${rosterHint}
4. Emin olmadığın satırlar için confidence (0..1) değerini düşür ve warning alanına kısa Türkçe not ekle.
5. Yalnızca aşağıdaki JSON şemasına uygun geçerli JSON döndür:
{
  "teams": [
    {
      "rank": 1,
      "teamName": "NEVER",
      "kills": 10,
      "players": [{ "name": "neverKOMAGENE", "kills": 4 }],
      "confidence": 0.95,
      "warning": ""
    }
  ],
  "warnings": []
}`;

  const parts = [
    { text: prompt },
    ...files.map((file) => ({
      inlineData: {
        data: file.buffer.toString('base64'),
        mimeType: file.mimeType || 'image/png',
      },
    })),
  ];

  const response = await ai.models.generateContent({
    model: modelUsed,
    contents: [{ role: 'user', parts }],
    config: {
      responseMimeType: 'application/json',
      temperature: 0.1,
    },
  });

  const rawText = response.text ?? '';
  if (!rawText.trim()) {
    throw new Error('Gemini modelinden boş yanıt döndü.');
  }

  let parsed: ExtractedPayload;
  try {
    parsed = JSON.parse(stripJsonFences(rawText)) as ExtractedPayload;
  } catch (err) {
    throw new Error(
      `Gemini yanıtı geçerli JSON olarak ayrıştırılamadı: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const rawTeams: RawTeamMatchInput[] = (parsed.teams ?? [])
    .filter((t) => typeof t.rank === 'number' && Number.isFinite(t.rank) && t.rank >= 1)
    .map((t) => {
      const cleanedName = matchRosterName((t.teamName || '').trim(), rosterNames);
      const players = Array.isArray(t.players)
        ? t.players
            .filter((p) => p && typeof p.name === 'string' && p.name.trim().length > 0)
            .map((p) => ({
              name: p.name!.trim(),
              kills: Math.max(0, Math.trunc(Number(p.kills) || 0)),
            }))
        : undefined;

      return {
        rank: Math.trunc(t.rank!),
        teamName: cleanedName || `TEAM #${Math.trunc(t.rank!)}`,
        kills: Math.max(0, Math.trunc(Number(t.kills) || 0)),
        players,
        confidence: typeof t.confidence === 'number' ? t.confidence : undefined,
        warning: t.warning?.trim() || undefined,
      };
    });

  const deduped = deduplicateByRank(rawTeams);
  const teams = normalizeMatchTeams(deduped);
  const validationWarnings = validateMatch(teams);
  const modelWarnings = Array.isArray(parsed.warnings)
    ? parsed.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : [];

  return {
    teams,
    warnings: Array.from(new Set([...modelWarnings, ...validationWarnings])),
    modelUsed,
  };
}
