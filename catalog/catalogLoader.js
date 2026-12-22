/**
 * SkillMatch catalog loader (Day 9).
 *
 *   const catalog = loadCatalog();            // reads catalog.json, validates, throws if invalid
 *   catalog.hasLesson('frontend-1-1')         // true only for REVIEWED lessons
 *   catalog.getLesson('frontend-1-1')         // lesson object (deep-frozen) or undefined
 *   catalog.lessonIds()                       // all servable lesson ids
 *   catalog.lessonIdsForNode('frontend-1')
 *   catalog.availableNodes()                  // nodes with at least one reviewed lesson
 *
 * Rules enforced here:
 *   - only reviewed lessons are served (drafts are dropped)
 *   - an invalid catalog throws CatalogError (fail at startup, not at request time)
 *   - key point ids are converted to strings, so "1" and 1 never mismatch
 *   - the returned data is deep-frozen, so no route can change it by accident
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalog, parseForSteps } from './validateCatalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = path.join(__dirname, 'catalog.json');

class CatalogError extends Error {
  constructor(message, errors = [], warnings = []) {
    super(message);
    this.name = 'CatalogError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
}

function normaliseLesson(lesson) {
  const l = JSON.parse(JSON.stringify(lesson)); // private copy
  l.keyPoints = l.keyPoints.map((kp) => ({ ...kp, id: String(kp.id), tier: kp.tier || 'core' }));
  for (const v of l.variants) {
    for (const q of v.quizPool.fallbackQuestions) q.keyPoint = String(q.keyPoint);
    if (v.type === 'task') {
      v.guideClips = (v.guideClips || []).map((c) => ({ ...c, stepNumbers: parseForSteps(c.forSteps) }));
    }
  }
  return l;
}

/**
 * @param {object}  [opts]
 * @param {string}  [opts.filePath]   path to catalog.json
 * @param {object}  [opts.data]       use this object instead of reading a file (for tests)
 * @param {boolean} [opts.quiet]      do not print warnings
 */
function loadCatalog(opts = {}) {
  let data = opts.data;
  if (!data) {
    const filePath = opts.filePath || process.env.CATALOG_PATH || DEFAULT_PATH;
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      throw new CatalogError(`Cannot read catalog file ${filePath}: ${e.message}`);
    }
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new CatalogError(`catalog.json is not valid JSON: ${e.message}`);
    }
  }

  const { errors, warnings } = validateCatalog(data);
  if (errors.length) {
    throw new CatalogError(
      `Catalog invalid: ${errors.length} error(s).\n - ${errors.join('\n - ')}`,
      errors,
      warnings
    );
  }
  if (!opts.quiet && warnings.length) {
    console.warn(`[catalog] ${warnings.length} warning(s):\n - ${warnings.join('\n - ')}`);
  }

  // keep only reviewed lessons
  const nodes = [];
  const lessonsById = new Map();
  const lessonToNode = new Map();
  for (const node of data.nodes) {
    const lessons = node.lessons.filter((l) => l.reviewed === true).map(normaliseLesson);
    lessons.forEach((l) => {
      lessonsById.set(l.id, l);
      lessonToNode.set(l.id, node.id);
    });
    const { lessons: _drop, ...meta } = node;
    nodes.push({ ...meta, lessons });
  }

  const frozen = deepFreeze({
    catalogVersion: data.catalogVersion,
    updatedOn: data.updatedOn,
    tracks: data.tracks.map((t) => ({ ...t })),
    nodes,
  });

  return Object.freeze({
    data: frozen,
    warnings,
    hasLesson: (id) => lessonsById.has(id),
    getLesson: (id) => lessonsById.get(id),
    nodeIdForLesson: (id) => lessonToNode.get(id),
    lessonIds: () => [...lessonsById.keys()],
    lessonIdsForNode: (nodeId) => (nodes.find((n) => n.id === nodeId)?.lessons || []).map((l) => l.id),
    availableNodes: () => nodes.filter((n) => n.status === 'available' && n.lessons.length > 0),
  });
}

export { loadCatalog, CatalogError };
