import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import n3 from 'n3';

const { Parser } = n3;
const input = path.resolve(
  process.argv[2] || fileURLToPath(new URL('../../data', import.meta.url))
);
const output = path.resolve(
  process.argv[3] ||
    fileURLToPath(new URL('../../data/rag/entities.json', import.meta.url))
);
const base = 'https://dice-research.org/';
const schema = 'https://schema.dice-research.org/';
const arrays = new Set([
  'sameAs',
  'content',
  'contenthtml',
  'project',
  'relatedProject',
  'relatedDemo',
  'partner',
  'funder',
  'author',
  'authorName',
  'awardee',
  'awardeeExternal',
  'tag',
  'member',
  'developer',
]);
const relations = new Set([
  'role',
  'project',
  'relatedProject',
  'relatedDemo',
  'partner',
  'funder',
  'author',
  'awardee',
  'member',
  'maintainer',
  'developer',
  'lead',
]);
const fields = new Set([
  'namePrefix',
  'phone',
  'fax',
  'email',
  'chat',
  'office',
  'photo',
  'sameAs',
  'name',
  'tagline',
  'content',
  'contenthtml',
  'status',
  'startDate',
  'endDate',
  'publicationTag',
  'title',
  'publicationType',
  'url',
  'pdfUrl',
  'doi',
  'presentationUrl',
  'videoUrl',
  'bibsonomyId',
  'source',
  'year',
  'authorName',
  'awardeeExternal',
  'tag',
  ...relations,
]);
const raw = Object.create(null);

function walk(dir) {
  for (const entry of fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (
      ['rag', 'papers_all'].includes(entry.name) ||
      /example/i.test(entry.name)
    )
      continue;
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(filename);
    } else if (entry.name.endsWith('.ttl')) {
      let quads;
      try {
        quads = new Parser().parse(fs.readFileSync(filename, 'utf8'));
      } catch (error) {
        throw new Error(`Cannot parse ${filename}: ${error.message}`);
      }
      for (const { subject, predicate, object } of quads) {
        if (subject.termType !== 'NamedNode') continue;
        const id = subject.value;
        const entity =
          raw[id] ||
          (raw[id] = {
            id,
            path: id.startsWith(base) ? `/${id.slice(base.length)}` : null,
            data: {},
            types: [],
          });
        if (
          predicate.value === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
        ) {
          entity.types.push(object.value);
          continue;
        }
        const isSameAs =
          predicate.value === 'http://www.w3.org/2002/07/owl#sameAs';
        if (!isSameAs && !predicate.value.startsWith(schema)) continue;
        const field = isSameAs
          ? 'sameAs'
          : predicate.value.slice(schema.length);
        if (!fields.has(field)) continue;
        if (arrays.has(field)) {
          const values = entity.data[field] || (entity.data[field] = []);
          if (!values.includes(object.value)) values.push(object.value);
        } else {
          // A project and an award can share one URI. Keep both names searchable.
          if (
            field === 'name' &&
            entity.data.name &&
            entity.data.name !== object.value
          ) {
            const aliases =
              entity.data.alternateNames || (entity.data.alternateNames = []);
            if (!aliases.includes(entity.data.name))
              aliases.push(entity.data.name);
          }
          entity.data[field] = object.value;
        }
      }
    }
  }
}
walk(input);

// Keep references bounded: context needs names and member/staff roles, not cycles.
function reference(id, includeRole = true) {
  const target = raw[id];
  const data = {};
  if (target?.data.name) data.name = target.data.name;
  if (target?.data.tagline) data.tagline = target.data.tagline;
  if (includeRole && target?.data.role)
    data.role = reference(target.data.role, false);
  return { id, path: target?.path || null, data };
}

// Only searchable RDF classes get vectors. Roles and schema definitions
// remain available for resolving references in context.
const kinds = new Map(
  ['Person', 'Group', 'Demo', 'Partner', 'Funder', 'Award'].map(type => [
    schema + type,
    type.toLowerCase(),
  ])
);
kinds.set(schema + 'Publication', 'paper');
const entities = Object.create(null);
for (const id of Object.keys(raw).sort()) {
  const entity = raw[id];
  const data = { ...entity.data };
  for (const field of relations) {
    if (!data[field]) continue;
    data[field] = Array.isArray(data[field])
      ? data[field].map(id => reference(id))
      : reference(data[field]);
  }
  entities[id] = { id, path: entity.path, data };
  const kind = entity.types.map(type => kinds.get(type)).find(Boolean);
  if (kind) entities[id].kind = kind;
  if (
    entity.types.some(
      type =>
        type === `${schema}Project` ||
        raw[type]?.types.includes(`${schema}ProjectType`)
    )
  ) {
    if (!kind) entities[id].kind = 'project';
    entities[id].staff = [];
  }
  if (
    entities[id].kind !== 'paper' &&
    (/[/#]example/i.test(id) || /^example( |$)/i.test(data.name || ''))
  )
    delete entities[id].kind;
}
for (const entity of Object.values(raw)) {
  if (!entity.types.includes(`${schema}Person`)) continue;
  const role = raw[entity.data.role];
  if (
    String(entity.data.role || '')
      .toLowerCase()
      .endsWith('/alumni') ||
    role?.data.name?.toLowerCase() === 'alumni'
  )
    continue;
  for (const project of entity.data.project || []) {
    if (entities[project]?.staff)
      entities[project].staff.push(reference(entity.id));
  }
}
fs.mkdirSync(path.dirname(output), { recursive: true });
const temporary = `${output}.tmp`;
fs.writeFileSync(temporary, JSON.stringify(entities, null, 2) + '\n');
fs.renameSync(temporary, output);
console.log(`Wrote ${Object.keys(entities).length} entities to ${output}`);
