/** A small streaming client for any OpenAI-compatible chat endpoint. */
import { config } from '../config.ts';

const BASE_URLS: Record<string, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  ollama: 'http://localhost:11434/v1',
};

/** Providers attach extra fields to tool calls (Gemini's thought signatures) and need them back unchanged. */
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string }; [extra: string]: unknown }
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface ToolSpec { type: 'function'; function: { name: string; description: string; parameters: unknown } }
export interface Completion { content: string; toolCalls: ToolCall[]; inputTokens: number; outputTokens: number }
export type Chat = (messages: ChatMessage[], tools: ToolSpec[], onText: (delta: string) => void) => Promise<Completion>;

interface Chunk {
  choices?: { delta?: { content?: string | null; tool_calls?: (Partial<ToolCall> & { index?: number })[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

export function createChat(): Chat | null {
  const { provider, model, apiKey, baseUrl, timeoutMs } = config.llm;
  if (!provider) return null;
  const base = (baseUrl || BASE_URLS[provider])?.replace(/\/$/, '');
  if (!base) throw new Error(`Unknown LLM_PROVIDER "${provider}". Use one of ${Object.keys(BASE_URLS).join(', ')}, or set LLM_BASE_URL.`);
  if (!model) throw new Error('LLM_MODEL is required when LLM_PROVIDER is set.');
  if (!apiKey && provider !== 'ollama') throw new Error('LLM_API_KEY is required for this provider.');

  return async (messages, tools, onText) => {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey || 'none'}` },
      body: JSON.stringify({ model, messages, tools, temperature: 0, stream: true, stream_options: { include_usage: true } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok || !response.body) throw new Error(`LLM answered ${response.status}: ${(await response.text()).slice(0, 200)}`);

    const out: Completion = { content: '', toolCalls: [], inputTokens: 0, outputTokens: 0 };
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const data = line.replace(/^data:\s*/, '').trim();
        if (!line.startsWith('data:') || !data || data === '[DONE]') continue;
        const chunk = JSON.parse(data) as Chunk;
        if (chunk.usage) {
          out.inputTokens = chunk.usage.prompt_tokens ?? out.inputTokens;
          out.outputTokens = chunk.usage.completion_tokens ?? out.outputTokens;
        }
        const delta = chunk.choices?.[0]?.delta;
        if (delta?.content) { out.content += delta.content; onText(delta.content); }
        for (const [position, part] of (delta?.tool_calls ?? []).entries()) {
          const { index = position, function: fn, ...rest } = part;
          const call = (out.toolCalls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
          Object.assign(call, { ...rest, id: rest.id || call.id, type: 'function' });
          call.function.name += fn?.name ?? '';
          call.function.arguments += fn?.arguments ?? '';
        }
      }
    }
    out.toolCalls = out.toolCalls.filter(Boolean).map((call, i) => ({ ...call, id: call.id || `call_${i}_${Date.now()}` }));
    return out;
  };
}
