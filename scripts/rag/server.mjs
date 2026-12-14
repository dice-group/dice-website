import 'dotenv/config';
import http from 'node:http';
import { spawn } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { replacePapers, runRag } from './run-rag.mjs';
import { RagError, publicRagError } from './errors.mjs';

const PORT = Number(process.env.RAG_PORT || 8787);
const deployment = process.env.RAG_DEPLOYMENT_ID || 'local';
const ingestionReport = path.join(
  tmpdir(),
  `dice-ingestion-${randomUUID()}.json`
);
const stateDir = process.env.RAG_INGESTION_STATE_DIR || './data/rag/ingestion';
const paperFile = path.join(stateDir, 'papers.json');
const token = process.env.RAG_INGESTION_TOKEN;
let ingestionDeployment = deployment;
let ingestionStatus = 'disabled';
if (existsSync(paperFile))
  replacePapers(JSON.parse(readFileSync(paperFile, 'utf8')));

function getIngestionReport() {
  let report = {};
  try {
    report = JSON.parse(readFileSync(ingestionReport, 'utf8'));
  } catch {}
  return {
    ...report,
    deployment: ingestionDeployment,
    status: ingestionStatus,
  };
}

async function triggerIngestion(req, res) {
  if (!token || req.headers.authorization !== `Bearer ${token}`)
    return sendJson(res, 401, { error: 'Unauthorized' });

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10 * 1024 * 1024)
      return sendJson(res, 413, { error: 'Paper list too large' });
    chunks.push(chunk);
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON' });
  }
  const { deployment: id, papers } = payload || {};
  // The worker removes missing publications, so never accept an empty snapshot.
  if (
    typeof id !== 'string' ||
    !/^\d+-\d+$/.test(id) ||
    !Array.isArray(papers) ||
    !papers.length ||
    !papers.every(
      paper =>
        paper?.kind === 'paper' &&
        typeof paper.id === 'string' &&
        paper.id.startsWith('https://dice-research.org/papers/') &&
        paper.data &&
        typeof paper.data === 'object'
    )
  )
    return sendJson(res, 400, { error: 'Invalid deployment or papers' });
  if (ingestionStatus === 'running')
    return sendJson(res, 409, { error: 'Ingestion already running' });

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(paperFile + '.tmp', JSON.stringify(papers));
  renameSync(paperFile + '.tmp', paperFile);
  replacePapers(papers);
  startIngestion(id);
  sendJson(res, 202, { deployment: id });
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers': 'content-type',
  });

  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });

    res.end();
    return;
  }

  if (
    req.method === 'GET' &&
    ['/health', '/api/rag/health'].includes(req.url)
  ) {
    sendJson(res, 200, {
      status: 'ok',
      deployment,
    });

    return;
  }

  if (req.method === 'GET' && req.url === '/api/rag/ingestion') {
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, getIngestionReport());
    return;
  }

  if (req.method === 'POST' && req.url === '/api/rag/ingestion') {
    try {
      await triggerIngestion(req, res);
    } catch (error) {
      console.error('Cannot trigger paper ingestion:', error);
      sendJson(res, 500, { error: 'Cannot trigger paper ingestion' });
    }
    return;
  }

  if (req.method === 'POST' && req.url === '/api/rag') {
    const requestId = randomUUID();
    try {
      let body = '';

      for await (const chunk of req) {
        body += chunk;
      }

      let data;
      try {
        data = JSON.parse(body || '{}');
      } catch {
        throw new RagError(
          'INVALID_REQUEST',
          'The request must contain valid JSON.',
          400
        );
      }

      const question =
        typeof data?.question === 'string' ? data.question.trim() : '';

      if (!question) {
        sendJson(res, 400, {
          error: 'question is required',
        });

        return;
      }

      console.log(`RAG query: ${question}`);

      const result = await runRag(question);

      sendJson(res, 200, result);
    } catch (error) {
      console.error(`RAG request ${requestId} failed:`, error);
      const failure = publicRagError(error, requestId);
      sendJson(res, failure.status, failure.body);
    }

    return;
  }

  sendJson(res, 404, {
    error: 'Not found',
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RAG API listening on http://127.0.0.1:${PORT}`);
  if (process.env.RAG_INGEST_PAPERS === '1') startIngestion(deployment);
});

function startIngestion(id) {
  rmSync(ingestionReport, { force: true });
  ingestionDeployment = id;
  ingestionStatus = 'running';
  mkdirSync(stateDir, { recursive: true });
  // flock is released by the OS on termination; no stale lock-file recovery.
  // The shared volume also serializes old/new containers during a rollout.
  const child = spawn(
    'flock',
    [
      '--exclusive',
      path.join(stateDir, 'ingestion.lock'),
      process.execPath,
      fileURLToPath(new URL('./ingest-papers.mjs', import.meta.url)),
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        RAG_DEPLOYMENT_ID: id,
        RAG_INGESTION_REPORT: ingestionReport,
        ...(existsSync(paperFile) && { RAG_ENTITY_STORE: paperFile }),
      },
    }
  );
  child.on('error', error => {
    ingestionStatus = 'failed';
    console.error('Cannot launch paper ingestion:', error);
  });
  child.on('exit', code => {
    ingestionStatus = code === 0 ? 'complete' : 'failed';
  });
}
