import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadStore, snapshotFrom, stageStore } from './entity-store.mjs';

const base = 'https://dice-research.org/';
const paper = {
  id: base + 'papers/test',
  kind: 'paper',
  data: { title: 'Test' },
};
const person = { id: base + 'Alice', data: { name: 'Alice' } };
const project = { id: base + 'project', data: {}, staff: [person] };
const seed = { [person.id]: person, [paper.id]: paper, [project.id]: project };

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'rag-test-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'seed.json');
  writeFileSync(file, JSON.stringify(seed));
  return { dir, restart: () => loadStore(dir, file) };
}

test('rejects empty, ambiguous and malformed snapshots before ingestion', () => {
  for (const entities of [
    {},
    [],
    null,
    { [person.id]: person },
    { [paper.id]: paper },
    { ...seed, [paper.id]: { ...paper, kind: undefined } },
    { ...seed, [person.id]: project },
    { ...seed, [person.id]: { ...person, data: [] } },
    { ...seed, [project.id]: { ...project, staff: {} } },
  ])
    assert.throws(() => snapshotFrom({ entities }, seed));
  for (const papers of [[], [person], [paper, paper], null])
    assert.throws(() => snapshotFrom({ papers }, seed));
  assert.throws(() => snapshotFrom({ entities: seed, papers: [paper] }, seed));
});

test('only committed snapshots replace context and survive restart', () => {
  const { dir, restart } = fixture();
  const updated = {
    ...person,
    data: { name: 'Alice', role: { data: { name: 'Lead' } } },
  };
  const entities = {
    ...seed,
    [person.id]: updated,
    [project.id]: { ...project, staff: [] },
  };
  const staged = stageStore(dir, seed, snapshotFrom({ entities }, seed));
  assert.deepEqual(JSON.parse(readFileSync(staged.pending)), entities);
  assert.deepEqual(restart(), seed);
  assert.deepEqual(staged.commit(), {
    entitiesSynced: 3,
    entitiesAdded: 0,
    entitiesRemoved: 0,
    entitiesUpdated: 2,
  });
  assert.deepEqual(restart(), entities);
  const failed = stageStore(dir, entities, seed);
  rmSync(failed.pending);
  assert.throws(() => failed.commit());
  assert.deepEqual(restart(), entities);
});

test('legacy requests keep other records and old volumes cannot override a new snapshot', () => {
  const { dir, restart } = fixture();
  const other = { ...paper, id: base + 'papers/other' };
  const papers = [other];
  writeFileSync(path.join(dir, 'papers.json'), JSON.stringify(papers));
  const merged = snapshotFrom({ papers }, seed);
  assert.deepEqual(restart(), merged);
  assert.equal(merged[paper.id], undefined);
  assert.deepEqual(merged[project.id], project);
  const stats = stageStore(dir, merged, seed).commit();
  assert.equal(stats.entitiesRemoved, 1);
  assert.equal(stats.entitiesAdded, 1);
  assert.deepEqual(restart(), seed);
});
