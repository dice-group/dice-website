import OpenAI from 'openai';
import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRagError } from './errors.mjs';

process.env.DICE_LLM_API_KEY = 'test';
process.env.DICE_LLM_BASE_URL = 'https://test.invalid/v1';
const { askLlm } = await import('./ask-rag.mjs');

function completion(content) {
  return Response.json({
    id: 'test-completion',
    choices: [{ finish_reason: 'stop', message: { content } }],
  });
}

test('requests strict structured answers and validates the result', async t => {
  t.mock.method(OpenAI.prototype, 'fetchWithTimeout', async (_, options) => {
    const format = JSON.parse(options.body).response_format;
    assert.equal(format.type, 'json_schema');
    assert.equal(format.json_schema.strict, true);
    assert.deepEqual(format.json_schema.schema.required, [
      'answer',
      'sourceNumbers',
    ]);
    return completion('{"answer":"ok","sourceNumbers":[1,1]}');
  });
  assert.deepEqual(await askLlm('test', ''), {
    answer: 'ok',
    sourceNumbers: [1],
  });
});

test('logs a bounded excerpt near the parse failure only on the server', async t => {
  const malformed = '{"answer":"' + 'a'.repeat(2000) + 'private",BAD}';
  t.mock.method(OpenAI.prototype, 'fetchWithTimeout', async () =>
    completion(malformed)
  );
  await assert.rejects(askLlm('test', ''), error => {
    assert.equal(error.code, 'LLM_INVALID_JSON');
    assert.equal(error.cause.completionId, 'test-completion');
    assert.ok(error.cause.parseError);
    assert.equal(error.cause.length, malformed.length);
    assert.equal(error.cause.excerpt.length, 1024);
    assert.match(error.cause.excerpt, /private/);
    const failure = publicRagError(error, 'request-id');
    assert.equal(failure.body.requestId, 'request-id');
    assert.doesNotMatch(
      JSON.stringify(failure),
      /private|test-completion|parseError/
    );
    return true;
  });
});

test('falls back once when the provider rejects response_format', async t => {
  const requests = [];
  t.mock.method(OpenAI.prototype, 'fetchWithTimeout', async (_, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) {
      return Response.json(
        { error: { message: 'unsupported response_format' } },
        { status: 400 }
      );
    }
    return completion('{"answer":"ok","sourceNumbers":[]}');
  });
  assert.equal((await askLlm('test', '')).answer, 'ok');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].response_format, undefined);
});

test('does not retry unrelated request failures', async t => {
  const fetch = t.mock.method(OpenAI.prototype, 'fetchWithTimeout', async () =>
    Response.json({ error: { message: 'context too long' } }, { status: 400 })
  );
  await assert.rejects(askLlm('test', ''), { code: 'LLM_REQUEST' });
  assert.equal(fetch.mock.callCount(), 1);
});
