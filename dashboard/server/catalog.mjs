/**
 * The model catalog: dashboard/catalog/paiton-models.json, validated once at start-up.
 * Chat models carry launch information; image/video/3D tools carry terminal commands and guides.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '..', '..');
export const catalogFile = path.resolve(here, '..', 'catalog', 'paiton-models.json');

const CATEGORIES = new Set(['chat', 'image', 'video', '3d', 'tools']);

function validate(model) {
  const problems = [];
  if (typeof model.id !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/.test(model.id)) problems.push('id');
  if (typeof model.name !== 'string' || !model.name) problems.push('name');
  if (!CATEGORIES.has(model.category)) problems.push('category');
  if (typeof model.blurb !== 'string') problems.push('blurb');
  if (typeof model.guide !== 'string') problems.push('guide');
  if (model.category === 'chat') {
    if (!model.api || typeof model.api.model !== 'string' || !Number.isInteger(model.api.port)) problems.push('api');
    if (!model.launch || typeof model.launch.script !== 'string') problems.push('launch');
  }
  return problems;
}

export function loadCatalog() {
  const raw = JSON.parse(readFileSync(catalogFile, 'utf8'));
  const models = (raw.models ?? []).map((model) => {
    const problems = validate(model);
    if (problems.length) {
      throw new Error(`catalog entry "${model.id ?? '?'}" is invalid: ${problems.join(', ')}`);
    }
    return model;
  });
  const ids = new Set();
  for (const model of models) {
    if (ids.has(model.id)) throw new Error(`duplicate catalog id "${model.id}"`);
    ids.add(model.id);
  }
  return { models, chatModels: models.filter((model) => model.category === 'chat') };
}

/** Container name for a model at a port: the catalog template may contain {port}. */
export function containerName(model, port) {
  if (!model.container) return null;
  return model.container.replace('{port}', String(port));
}

/** The API base URL a running server answers on. */
export function serverUrl(bind, port) {
  const host = bind === '0.0.0.0' || bind === '::' ? '127.0.0.1' : bind;
  return `http://${host}:${port}`;
}