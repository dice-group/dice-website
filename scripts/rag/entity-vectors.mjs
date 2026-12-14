import { createHash } from 'node:crypto';

export const kinds = [
  'person',
  'project',
  'group',
  'demo',
  'partner',
  'funder',
  'award',
];
export const hash = value => createHash('sha256').update(value).digest('hex');

// Same URI-based UUID as the full indexer.
export function pointId(value) {
  const h = hash(value);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(
    16,
    20
  )}-${h.slice(20, 32)}`;
}

function searchText({ kind, data }, name) {
  const lines = [`Type: ${kind}`, `Name: ${name}`];
  for (const field of [
    'tagline',
    'content',
    'contenthtml',
    'year',
    'tag',
    'role',
    'project',
    'awardee',
    'awardeeExternal',
    'member',
    'developer',
    'maintainer',
    'relatedProject',
  ]) {
    const values = [data[field]]
      .flat()
      .map(value => (typeof value === 'string' ? value : value?.data?.name))
      .filter(Boolean);
    if (values.length) lines.push(`${field}: ${values.join(', ')}`);
  }
  return lines
    .join('\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

export async function syncEntityVectors({
  entities,
  indexed,
  client,
  collection,
  embed,
  model,
  report,
}) {
  const targets = Object.values(entities).filter(entity =>
    kinds.includes(entity.kind)
  );
  // Older snapshots only tagged publications. They cannot authorize deletions.
  if (!targets.length) return;
  for (const entity of targets) {
    const { id: uri, kind, data } = entity;
    if (indexed.has(uri)) continue;
    const name = data.name || data.title || uri;
    const text = searchText(entity, name);
    const vector = await embed(text);
    await client.upsert(collection, {
      wait: true,
      points: [
        {
          id: pointId(uri),
          vector,
          payload: {
            uri,
            kind,
            name,
            text,
            contentHash: hash(text),
            embeddingModel: model,
          },
        },
      ],
    });
    report.entityVectorsAdded++;
  }

  // Delete only points owned by the website indexer. A URI can have more
  // than one RDF type, so presence in the full snapshot wins over its kind.
  const removed = [];
  for (const [uri, id] of indexed) {
    if (
      typeof uri === 'string' &&
      uri.startsWith('https://dice-research.org/') &&
      !Object.hasOwn(entities, uri) &&
      id === pointId(uri)
    )
      removed.push(id);
  }
  if (removed.length) {
    await client.delete(collection, { wait: true, points: removed });
    report.entityVectorsRemoved = removed.length;
  }
}
