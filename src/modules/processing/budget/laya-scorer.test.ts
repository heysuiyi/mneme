import { describe, expect, it, vi } from 'vitest';
import { LayaBoundaryScorer } from './laya-scorer.js';
import { renderWindow } from './boundaries.js';
import type { BoundaryWindow } from './types.js';
import { BudgetProcessor } from '../budget-processor.js';
import { createProcessor } from '../create-processor.js';
import { normalizeError } from '../../../interfaces/http/errors.js';

const window = (boundary = 0): BoundaryWindow => ({ boundary, title: '条件', headingPath: ['结果'], left: 'A 更快。', right: '但必须放入内存。' });
const choice = (positive: number, confidence = .8) => ({ type: 'choice', choice: positive >= .5 ? 'A' : 'B',
  probabilities: { A: positive, B: 1 - positive }, confidence, answer_confidence: .99, action: { act_probability: 1 } });
const item = () => ({ answers: { dependency: choice(.9, .75), separation: choice(.1, .85) },
  usage: { truncated: false, state_tokens_dropped: 0, truncated_questions: [] as unknown[] } });
const ok = (count = 1) => Response.json({ results: Array.from({ length: count }, item) });

describe('Laya boundary scorer', () => {
  it('uses the batch wire contract, bounds request size and preserves boundary IDs', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(ok());
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya:8010/', apiKey: 'test-key', batchSize: 2 }, fetcher);
    const windows = [window(4), window(7), window(12)];
    const signals = await scorer.score(windows);
    expect(signals).toEqual(windows.map((w) => ({ boundary: w.boundary, dependency: .9, separation: .1, confidence: .75 })));
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('http://laya:8010/v1/systemone/batch');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-key' });
    expect(init?.redirect).toBe('error');
    const body = JSON.parse(init!.body as string);
    expect(body).toMatchObject({ states: windows.slice(0, 2).map(renderWindow), model: 'multilingual', max_len: 4096, head_max_len: 512, batch_size: 2 });
    expect(Object.keys(body.questions)).toEqual(['dependency', 'separation']);
  });

  it('keeps low confidence distinct from the winning option probability', async () => {
    const response = item(); response.answers.dependency.confidence = .04;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [response] }));
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya' }, fetcher);
    const processor = new BudgetProcessor({ embed: vi.fn() }, {}, scorer, 4);
    const plan = await processor.inspect({ content: 'First.\n\nHowever, only in memory.' });
    expect(plan.boundaries[0].source).toBe('structure');
    expect(plan.boundaries[0].dependency).toBe(.9);
  });

  it('uses accepted model scores and publishes the separate v4 processing result', async () => {
    const embed = vi.fn(async (texts: string[]) => texts.map(() => [1]));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const processor = new BudgetProcessor({ embed }, {}, new LayaBoundaryScorer({ baseUrl: 'http://laya' }, fetcher), 4);
    const input = { content: 'Claim.\n\nCondition.' };
    expect((await processor.inspect(input)).boundaries[0]).toMatchObject({ source: 'scorer', dependency: .9, separation: .1, confidence: .75 });
    const processed = await processor.process(input);
    expect(processed.chunkingVersion).toBe(4);
    expect(processed.chunks.map((c) => c.content).join('')).toBe(input.content);
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it('marks explicit abstention unusable even when confidence is high', async () => {
    const response = item();
    Object.assign(response.answers.separation, { abstention: true });
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya' }, vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [response] })));
    expect((await scorer.score([window()]))[0].confidence).toBe(0);
  });

  it.each(['flag', 'dropped', 'questions', 'missing'] as const)('rejects truncated or unverifiable context: %s', async (kind) => {
    const response = item();
    if (kind === 'flag') response.usage.truncated = true;
    if (kind === 'dropped') response.usage.state_tokens_dropped = 1;
    if (kind === 'questions') response.usage.truncated_questions = ['dependency'];
    if (kind === 'missing') Reflect.deleteProperty(response, 'usage');
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya' }, vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [response] })));
    await expect(scorer.score([window()])).rejects.toMatchObject({ code: 'BOUNDARY_SCORING_FAILED' });
  });

  it.each(['count', 'sum', 'confidence', 'answer', 'json', 'http'] as const)('rejects malformed or failed responses: %s', async (kind) => {
    const response = item();
    if (kind === 'sum') response.answers.dependency.probabilities.B = .8;
    if (kind === 'confidence') response.answers.dependency.confidence = 2;
    if (kind === 'answer') Reflect.deleteProperty(response.answers, 'separation');
    const reply = kind === 'json' ? new Response('invalid json') : kind === 'http' ? new Response('source text must not leak', { status: 503 })
      : Response.json({ results: kind === 'count' ? [] : [response] });
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya' }, vi.fn<typeof fetch>().mockResolvedValue(reply));
    await expect(scorer.score([window()])).rejects.toMatchObject({ code: 'BOUNDARY_SCORING_FAILED' });
  });

  it('aborts timed-out calls without retries or leaking source text into errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const scorer = new LayaBoundaryScorer({ baseUrl: 'http://laya', timeoutMs: 10 }, fetcher);
    const error = await scorer.score([window()]).catch((e: unknown) => e);
    expect(normalizeError(error)).toMatchObject({ code: 'BOUNDARY_SCORING_FAILED', status: 502 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(error)).not.toContain('内存');
  });

  it('makes no request for empty batches and validates configuration eagerly', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await new LayaBoundaryScorer({ baseUrl: 'http://laya' }, fetcher).score([])).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => new LayaBoundaryScorer({ baseUrl: 'http://laya/health' })).toThrow('service root');
    expect(() => new LayaBoundaryScorer({ baseUrl: 'file:///tmp' })).toThrow('Invalid');
    expect(() => new LayaBoundaryScorer({ baseUrl: 'http://laya', batchSize: 65 })).toThrow('LAYA_BATCH_SIZE');
    expect(() => createProcessor({ embed: vi.fn() }, 'budget-laya')).toThrow('LAYA_BASE_URL');
    expect(createProcessor({ embed: vi.fn() }, 'budget-laya', { baseUrl: 'http://laya' }).chunkingVersion).toBe(4);
  });
});
