import test from 'node:test';
import assert from 'node:assert/strict';
import { kinds, pointId, syncEntityVectors } from './entity-vectors.mjs';

const base = 'https://dice-research.org/';
const alice = { id: base + 'Alice', kind: 'person', data: { name: 'Alice' } };
const project = {
  id: base + 'Atlas',
  kind: 'project',
  data: { name: 'Atlas' },
};

function fixture(records, uris) {
  const added = [];
  const removed = [];
  const embeddings = [];
  const options = {
    entities: Object.fromEntries(records.map(e => [e.id, e])),
    indexed: new Map(
      uris.map(uri => [
        uri,
        {
          id: pointId(uri),
          payload: { name: records.find(e => e.id === uri)?.data.name },
        },
      ])
    ),
    collection: 'test',
    model: 'test-model',
    embed: async text => {
      embeddings.push(text);
      return [0, 1];
    },
    client: {
      upsert: async (_, { points }) => added.push(...points),
      delete: async (_, { points }) => removed.push(...points),
    },
    report: {
      entityVectorsAdded: 0,
      entityVectorsRenamed: 0,
      entityVectorsRemoved: 0,
    },
  };
  return { options, added, removed, embeddings };
}

test('backfills missing URI vectors, preserves edits, and removes only owned stale points', async () => {
  const gone = base + 'Gone';
  const { options, added, removed, embeddings } = fixture(
    [
      alice,
      project,
      { id: base + 'Role', data: {} },
      { id: base + 'papers/p', kind: 'paper', data: {} },
    ],
    [project.id, gone, 'https://other.invalid/example']
  );
  options.indexed.set(base + 'foreign', { id: 42 });
  await syncEntityVectors(options);
  assert.deepEqual(removed, [pointId(gone)]);
  assert.deepEqual(
    added.map(p => p.id),
    [pointId(alice.id)]
  );
  assert.equal(added[0].payload.kind, 'person');
  assert.equal(added[0].payload.uri, alice.id);
  assert.equal(added[0].payload.embeddingModel, 'test-model');
  assert.match(embeddings[0], /Name: Alice/);
  assert.deepEqual(options.report, {
    entityVectorsAdded: 1,
    entityVectorsRenamed: 0,
    entityVectorsRemoved: 1,
  });

  options.indexed.delete(gone);
  options.indexed.set(alice.id, added[0]);
  options.entities[alice.id] = {
    ...alice,
    data: { name: 'Alice', role: { data: { name: 'Professor' } } },
  };
  options.entities[project.id] = { ...project, staff: [alice] };
  await syncEntityVectors(options);
  assert.equal(embeddings.length, 1);
  assert.equal(added.length, 1);
  assert.equal(removed.length, 1);
});

test('older untyped snapshots cannot prune the vector index', async () => {
  const { options, removed, added } = fixture(
    [{ ...alice, kind: undefined }],
    [project.id]
  );
  await syncEntityVectors(options);
  assert.deepEqual(removed, []);
  assert.deepEqual(added, []);
});

test('failure to embed new records prevents stale point deletion', async () => {
  const { options, removed } = fixture([alice], [project.id]);
  options.embed = async () => {
    throw new Error('offline');
  };
  await assert.rejects(syncEntityVectors(options), /offline/);
  assert.deepEqual(removed, []);
});

test('every supported non-paper kind receives a searchable point', async () => {
  const { options, added } = fixture(
    kinds.map(kind => ({ kind, id: base + kind, data: { name: kind } })),
    []
  );
  await syncEntityVectors(options);
  assert.deepEqual(
    added.map(p => p.payload.kind),
    kinds
  );
});

test('renames refresh one existing point and retries skip the updated name', async () => {
  const { options, added, embeddings, removed } = fixture(
    [project, alice],
    [project.id, alice.id]
  );
  options.indexed.get(project.id).payload.source = 'projects/Atlas.ttl';
  options.entities[project.id] = { ...project, data: { name: 'SemanticAI' } };
  await syncEntityVectors(options);
  assert.equal(added.length, 1);
  assert.equal(added[0].id, pointId(project.id));
  assert.equal(added[0].payload.name, 'SemanticAI');
  assert.equal(added[0].payload.source, 'projects/Atlas.ttl');
  assert.match(embeddings[0], /Name: SemanticAI/);
  assert.doesNotMatch(embeddings[0], /Atlas/);
  assert.equal(options.report.entityVectorsRenamed, 1);
  assert.equal(options.report.entityVectorsAdded, 0);
  assert.deepEqual(removed, []);
  options.indexed.set(project.id, added[0]);
  options.entities[project.id].data.name = '  SemanticAI ';
  await syncEntityVectors(options);
  assert.equal(embeddings.length, 1);
});

test('alternate names remain searchable when a shared URI changes', async () => {
  const { options, added, embeddings } = fixture([project], [project.id]);
  options.entities[project.id] = {
    ...project,
    data: { name: 'Atlas', alternateNames: ['Atlas Award'] },
  };
  await syncEntityVectors(options);
  assert.match(embeddings[0], /Atlas Award/);
  options.indexed.set(project.id, added[0]);
  await syncEntityVectors(options);
  assert.equal(embeddings.length, 1);
  options.entities[project.id].data.alternateNames = ['Atlas Prize'];
  await syncEntityVectors(options);
  assert.match(embeddings[1], /Atlas Prize/);
});
