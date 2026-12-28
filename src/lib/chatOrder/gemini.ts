import 'server-only';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import type { OptionChanges } from '@/lib/chatOrder/types';

/**
 * Gemini as a parser only: free text → option changes, with a JSON response schema.
 * It never sees or sets prices, and its output is a proposal: zod checks the shape here,
 * and the engine checks every option against the shop (isOptionAllowed) before applying.
 * Called only when the rule-based parser (parser.ts) found nothing and the text looks
 * like a print instruction, within the chat AI budgets (mayCallGemini).
 */

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    isInstruction: { type: 'BOOLEAN', description: 'True only if the text asks to change how a document or photo is printed' },
    copies: { type: 'INTEGER' },
    color: { type: 'STRING', enum: ['bw', 'color', 'mixed'] },
    colorPages: { type: 'ARRAY', items: { type: 'INTEGER' } },
    sided: { type: 'STRING', enum: ['single', 'double'] },
    pageSize: { type: 'STRING', enum: ['A4', 'A3', 'Legal'] },
    binding: { type: 'STRING', enum: ['none', 'spiral', 'perfect', 'staple'] },
    lamination: { type: 'BOOLEAN' },
    plasticFile: { type: 'BOOLEAN' },
    unsupported: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Requested things not covered by these fields, in a few words each' },
  },
  required: ['isInstruction'],
} as const;

const outputSchema = z
  .object({
    isInstruction: z.boolean(),
    copies: z.number().int().min(1).max(100).optional(),
    color: z.enum(['bw', 'color', 'mixed']).optional(),
    colorPages: z.array(z.number().int().min(1).max(2000)).max(2000).optional(),
    sided: z.enum(['single', 'double']).optional(),
    pageSize: z.enum(['A4', 'A3', 'Legal']).optional(),
    binding: z.enum(['none', 'spiral', 'perfect', 'staple']).optional(),
    lamination: z.boolean().optional(),
    plasticFile: z.boolean().optional(),
    unsupported: z.array(z.string().trim().min(1).max(40)).max(5).optional(),
  })
  .strip();

export type GeminiParse = { ok: true; changes: OptionChanges | null; unsupported: string[] } | { ok: false; reason: string };

/** Validates a Gemini JSON reply into option changes (exported for tests). */
export function toOptionChanges(raw: unknown): GeminiParse {
  const parsed = outputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'invalid_output' };
  const { isInstruction, unsupported = [], colorPages, ...rest } = parsed.data;
  if (!isInstruction) return { ok: true, changes: null, unsupported: [] };
  const changes: OptionChanges = { ...rest };
  if (colorPages?.length) {
    changes.colorPages = [...new Set(colorPages)].sort((a, b) => a - b);
    changes.color = 'mixed';
  }
  return { ok: true, changes: Object.keys(changes).length ? changes : null, unsupported };
}

const PRINT_WORDS = /\b(cop(y|ies)|print|side[ds]?|colou?r|b\s*&?\s*w|black|white|bind|binding|spiral|staple|laminat\w*|a3|a4|legal|pages?|sheets?|plastic|double|single|both|front|back|set)\b/i;

/** Cheap gate so small talk never costs a Gemini call. */
export function looksLikeInstruction(text: string): boolean {
  return text.length <= 500 && PRINT_WORDS.test(text);
}

export async function parseWithGemini(text: string, context: { fileName?: string; pages?: number }): Promise<GeminiParse> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: 'missing_api_key' };
  const model = process.env.GEMINI_CHAT_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: [
                'You convert a print shop customer message into print options as JSON.',
                'Only fill a field the customer clearly asked for. Never invent values.',
                'Do not mention or estimate prices. If the message is not about how to print, set isInstruction to false.',
                context.fileName ? `The file is "${context.fileName}"${context.pages ? ` with ${context.pages} pages` : ''}.` : '',
              ].join('\n'),
            },
          ],
        },
        contents: [{ role: 'user', parts: [{ text: text.slice(0, 500) }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 256, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
      }),
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Gemini order parse returned error');
      return { ok: false, reason: `http_${res.status}` };
    }
    const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> };
    const body = data.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim();
    if (!body) return { ok: false, reason: 'empty_response' };
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
    return toOptionChanges(json);
  } catch (error) {
    const aborted = (error as { name?: string })?.name === 'AbortError';
    logger.warn({ err: error }, aborted ? 'Gemini order parse timed out' : 'Gemini order parse failed');
    return { ok: false, reason: aborted ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}
