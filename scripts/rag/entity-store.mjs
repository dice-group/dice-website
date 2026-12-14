import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';

const paperPrefix = 'https://dice-research.org/papers/';
const record = value =>
  value && typeof value === 'object' && !Array.isArray(value);
const validPaper = paper =>
  paper?.kind === 'paper' &&
  typeof paper.id === 'string' &&
  paper.id.startsWith(paperPrefix) &&
  record(paper.data);

export function snapshotFrom(payload, current) {
  const { entities, papers } = payload;
  if (entities === undefined) {
    // Older clients replace publications only. Preserve the latest other entities.
    if (!Array.isArray(papers) || !papers.length || !papers.every(validPaper))
      throw new Error('Invalid paper list');
    const next = Object.fromEntries(
      Object.entries(current).filter(([, entity]) => entity.kind !== 'paper')
    );
    for (const paper of papers) {
      if (Object.hasOwn(next, paper.id)) throw new Error('Duplicate paper');
      next[paper.id] = paper;
    }
    return next;
  }

  if (!record(entities) || papers !== undefined)
    throw new Error('Expected one entity snapshot');
  let paperCount = 0;
  let otherCount = 0;
  for (const [id, entity] of Object.entries(entities)) {
    if (
      !/^https:\/\/(schema\.)?dice-research\.org\/.+/.test(id) ||
      entity?.id !== id ||
      !record(entity.data) ||
      (entity.staff !== undefined && !Array.isArray(entity.staff))
    )
      throw new Error('Invalid entity');
    if (entity.kind === 'paper' || id.startsWith(paperPrefix)) {
      if (!validPaper(entity)) throw new Error('Invalid publication');
      paperCount++;
    } else otherCount++;
  }
  // Missing publications cause vector deletions. A paper-only map would also
  // silently discard all of the people and projects.
  if (!paperCount || !otherCount) throw new Error('Incomplete entity snapshot');
  return entities;
}

export function loadStore(dir, seed) {
  const file = path.join(dir, 'entities.json');
  const read = filename => JSON.parse(readFileSync(filename, 'utf8'));
  if (existsSync(file)) return snapshotFrom({ entities: read(file) });
  const current = read(seed);
  const legacy = path.join(dir, 'papers.json');
  return existsSync(legacy)
    ? snapshotFrom({ papers: read(legacy) }, current)
    : current;
}

export function stageStore(dir, current, next) {
  const file = path.join(dir, 'entities.json');
  const pending = path.join(dir, `pending-${randomUUID()}.json`);
  const stats = {
    entitiesSynced: 0,
    entitiesAdded: 0,
    entitiesUpdated: 0,
    entitiesRemoved: 0,
  };
  for (const [id, entity] of Object.entries(next)) {
    stats.entitiesSynced++;
    if (!current[id]) stats.entitiesAdded++;
    else if (!isDeepStrictEqual(entity, current[id])) stats.entitiesUpdated++;
  }
  for (const id of Object.keys(current)) if (!next[id]) stats.entitiesRemoved++;
  writeFileSync(pending, JSON.stringify(next), { flag: 'wx' });
  return {
    pending,
    commit() {
      renameSync(pending, file);
      return stats;
    },
  };
}
