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
    indexed: new Map(uris.map(uri => [uri, pointId(uri)])),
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
    report: { entityVectorsAdded: 0, entityVectorsRemoved: 0 },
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
  options.indexed.set(base + 'foreign', 42);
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
    entityVectorsRemoved: 1,
  });

  options.indexed.delete(gone);
  options.indexed.set(alice.id, added[0].id);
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
