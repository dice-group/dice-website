import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const endpoint =
  process.env.RAG_INGESTION_URL ||
  'https://dice-research.org/api/rag/ingestion';
const deployment = process.env.RAG_DEPLOYMENT_ID;
if (!deployment) throw new Error('RAG_DEPLOYMENT_ID is required');
const token = process.env.RAG_INGESTION_TOKEN;
if (!token) throw new Error('RAG_INGESTION_TOKEN is required');
if (new URL(endpoint).protocol !== 'https:')
  throw new Error('RAG_INGESTION_URL must use HTTPS');

const entities = JSON.parse(
  readFileSync(new URL('../../data/rag/entities.json', import.meta.url), 'utf8')
);
const papers = Object.values(entities).filter(
  entity => entity.kind === 'paper'
);
if (!papers.length) throw new Error('Refusing to ingest an empty paper list');

const response = await fetch(endpoint, {
  method: 'POST',
  redirect: 'error',
  headers: {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ deployment, entities }),
  signal: AbortSignal.timeout(60000),
});
if (
  response.status !== 202 ||
  (await response.json()).deployment !== deployment
)
  throw new Error(`RAG did not accept ingestion (HTTP ${response.status})`);

const deadline = Date.now() + 4 * 60 * 60 * 1000;
while (Date.now() < deadline) {
  let report;
  try {
    const response = await fetch(endpoint, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    report = await response.json();
  } catch (error) {
    console.warn(`Waiting for ingestion report: ${error.message}`);
  }
  if (
    report?.deployment === deployment &&
    ['complete', 'failed', 'disabled'].includes(report.status)
  ) {
    const summary = [
      '### Entity synchronization and paper PDF ingestion',
      '',
      `Status: ${report.status}`,
      '',
      '| Metric | Count |',
      '| --- | ---: |',
      ...Object.entries({
        'Entities synchronized (including papers)': report.entitiesSynced,
        'Entities added': report.entitiesAdded,
        'Entities updated': report.entitiesUpdated,
        'Entities removed': report.entitiesRemoved,
        'Non-paper vectors added': report.entityVectorsAdded,
        'Non-paper vectors refreshed after renames':
          report.entityVectorsRenamed,
        'Non-paper vectors removed': report.entityVectorsRemoved,
        'Papers found': report.papersFound,
        'With PDF URL': report.withPdfUrl,
        'Already unchanged': report.alreadyUnchanged,
        'New PDFs': report.newPdfs,
        'Changed PDFs': report.changedPdfs,
        'Reprocessed PDFs': report.reprocessedPdfs,
        'Failed PDFs': report.failedPdfs,
        'Chunks added': report.chunksAdded,
        'Chunks removed': report.chunksRemoved,
        'Paper metadata updated': report.metadataUpdated,
      }).map(([label, count]) => `| ${label} | ${count ?? 0} |`),
      '',
    ].join('\n');
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    if (report.status !== 'complete')
      throw new Error(
        `Paper ingestion ${report.status}; inspect RAG container logs`
      );
    if (report.entitiesSynced !== Object.keys(entities).length)
      throw new Error('RAG did not confirm the full entity snapshot');
    process.exit(0);
  }
  console.log(
    `Waiting for deployment ${deployment} to finish paper ingestion...`
  );
  await setTimeout(15000);
}
throw new Error(
  'Paper ingestion did not finish within four hours; it may still be running in the RAG container'
);
