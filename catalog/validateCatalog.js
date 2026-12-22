/**
 * SkillMatch catalog validator (Day 9).
 * Pure function: validateCatalog(data) -> { errors: string[], warnings: string[] }
 *  - errors   = the catalog must not be served (server should refuse to start)
 *  - warnings = worth fixing, but not blocking
 * No dependencies.
 */

const FORMATS = ['visual', 'auditory', 'kinesthetic'];
const VARIANT_TYPES = ['video', 'task'];
const NODE_STATUSES = ['available', 'planned', 'coming-soon'];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isInt = (v) => Number.isInteger(v);
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const isDate = (v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));


/**
 * Turns a guide clip's forSteps into step numbers.
 * Accepts: 2 | "2" | "1-3" | "4 and 7" | "2, 5" | "4 (hyperlinks)" | [4, 7]
 * Returns an array of numbers, or null if it cannot be understood.
 */
function parseForSteps(value) {
  if (Array.isArray(value)) return value.every(isPosInt) && value.length ? value : null;
  if (isPosInt(value)) return [value];
  if (typeof value !== 'string') return null;
  const text = value.replace(/\([^)]*\)/g, '').trim();
  if (!text) return null;
  const out = [];
  for (const part of text.split(/\s*(?:,|&|\band\b)\s*/i)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a > b) return null;
    for (let i = a; i <= b; i++) out.push(i);
  }
  return out;
}

function validateCatalog(data) {
  const errors = [];
  const warnings = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  const warn = (path, msg) => warnings.push(`${path}: ${msg}`);

  if (!isObj(data)) {
    err('catalog', 'must be a JSON object');
    return { errors, warnings };
  }
  if (!isPosInt(data.catalogVersion)) err('catalogVersion', 'must be a positive integer');
  if (!isDate(data.updatedOn)) err('updatedOn', 'must be a date like 2026-12-20');
  if (!isObj(data.rules)) err('rules', 'must be an object');

  // ---------- tracks ----------
  const trackIds = new Set();
  if (!Array.isArray(data.tracks) || data.tracks.length === 0) {
    err('tracks', 'must be a non-empty array');
  } else {
    data.tracks.forEach((t, i) => {
      const p = `tracks[${i}]`;
      if (!isObj(t)) return err(p, 'must be an object');
      if (!isStr(t.id)) err(p, 'id is required');
      else if (trackIds.has(t.id)) err(p, `duplicate track id "${t.id}"`);
      else trackIds.add(t.id);
      if (!isStr(t.title)) err(p, 'title is required');
    });
  }

  // ---------- global id registries ----------
  const nodeIds = new Set();
  const lessonIds = new Set();
  const questionIds = new Set();
  const kpIdTypes = new Map(); // "number"/"string" -> lesson ids (consistency warning)

  if (!Array.isArray(data.nodes) || data.nodes.length === 0) {
    err('nodes', 'must be a non-empty array');
    return { errors, warnings };
  }

  data.nodes.forEach((node, ni) => {
    const np = `nodes[${ni}]`;
    if (!isObj(node)) return err(np, 'must be an object');

    const nlabel = isStr(node.id) ? `node "${node.id}"` : np;
    if (!isStr(node.id)) err(np, 'id is required');
    else if (nodeIds.has(node.id)) err(nlabel, 'duplicate node id');
    else nodeIds.add(node.id);

    if (!isStr(node.title)) err(nlabel, 'title is required');
    if (!trackIds.has(node.track)) err(nlabel, `track "${node.track}" does not exist in tracks`);
    if (!NODE_STATUSES.includes(node.status))
      err(nlabel, `status must be one of ${NODE_STATUSES.join(', ')}`);
    if (!Array.isArray(node.lessons)) return err(nlabel, 'lessons must be an array');

    let reviewedCount = 0;
    node.lessons.forEach((lesson, li) => {
      const lp = isObj(lesson) && isStr(lesson.id) ? `lesson "${lesson.id}"` : `${nlabel}.lessons[${li}]`;
      if (!isObj(lesson)) return err(lp, 'must be an object');

      if (!isStr(lesson.id)) err(lp, 'id is required');
      else if (lessonIds.has(lesson.id)) err(lp, 'duplicate lesson id');
      else lessonIds.add(lesson.id);

      if (isStr(lesson.id) && isStr(node.id) && !lesson.id.startsWith(node.id + '-'))
        warn(lp, `id does not start with its node id "${node.id}-"`);
      if (!isStr(lesson.title)) err(lp, 'title is required');

      if (typeof lesson.reviewed !== 'boolean') {
        err(lp, 'reviewed must be true or false');
        return;
      }
      if (!lesson.reviewed) {
        warn(lp, 'reviewed is false: this lesson is a draft and will NOT be served (checks skipped)');
        return; // drafts are only checked for id/title uniqueness
      }
      reviewedCount += 1;
      validateReviewedLesson(lesson, lp);
    });

    if (node.status === 'available' && reviewedCount === 0)
      err(nlabel, 'status is "available" but it has no reviewed lessons');
    if (node.status !== 'available' && reviewedCount > 0)
      warn(nlabel, `has ${reviewedCount} reviewed lesson(s) but status is "${node.status}"`);
  });

  // keyPoint id type consistency (loader normalises to strings anyway)
  if (kpIdTypes.size > 1) {
    const parts = [...kpIdTypes].map(([t, ids]) => `${t}: ${ids.join(', ')}`);
    warn('keyPoints', `ids mix numbers and strings (${parts.join(' | ')}); loader will convert all to strings`);
  }

  // ---------- reviewed-lesson checks ----------
  function validateReviewedLesson(lesson, lp) {
    if (!isDate(lesson.reviewedOn)) err(lp, 'reviewedOn must be a date like 2026-12-20');
    if (!isStr(lesson.reviewedBy)) err(lp, 'reviewedBy is required for a reviewed lesson');
    if (!['beginner', 'intermediate', 'advanced'].includes(lesson.targetLevel))
      err(lp, 'targetLevel must be beginner, intermediate or advanced');
    if (!Array.isArray(lesson.goals) || lesson.goals.length === 0 || !lesson.goals.every(isStr))
      err(lp, 'goals must be a non-empty array of strings');
    if (Array.isArray(lesson.openItems) && lesson.openItems.length)
      warn(lp, `${lesson.openItems.length} open item(s): ${lesson.openItems.join(' | ')}`);

    // --- variants ---
    const variants = new Map(); // id -> variant
    if (!Array.isArray(lesson.variants) || lesson.variants.length === 0) {
      err(lp, 'needs at least one variant');
    } else {
      lesson.variants.forEach((v, vi) => {
        const vp = `${lp} variant "${isObj(v) && v.id ? v.id : vi}"`;
        if (!isObj(v)) return err(vp, 'must be an object');
        if (!isStr(v.id)) err(vp, 'id is required');
        else if (variants.has(v.id)) err(vp, 'duplicate variant id within the lesson');
        else variants.set(v.id, v);
        if (!VARIANT_TYPES.includes(v.type)) err(vp, `type must be one of ${VARIANT_TYPES.join(', ')}`);
        if (!Array.isArray(v.formats) || v.formats.length === 0) err(vp, 'formats must be a non-empty array');
        else v.formats.forEach((f) => { if (!FORMATS.includes(f)) err(vp, `unknown format "${f}"`); });
        if (!isPosInt(v.durationMin)) err(vp, 'durationMin must be a positive integer');
        if (v.type === 'video') validateVideoVariant(v, vp);
        if (v.type === 'task') validateTaskVariant(v, vp);
      });
    }

    // --- key points ---
    const kps = new Map(); // String(id) -> kp
    let missingTier = 0;
    if (!Array.isArray(lesson.keyPoints) || lesson.keyPoints.length === 0) {
      err(lp, 'needs key points (the quiz is built only from them)');
    } else {
      if (lesson.keyPoints.length < 3) warn(lp, `only ${lesson.keyPoints.length} key point(s); quizzes need at least 3 to vary`);
      lesson.keyPoints.forEach((kp, ki) => {
        const kpp = `${lp} keyPoint[${ki}]`;
        if (!isObj(kp)) return err(kpp, 'must be an object');
        if (!(isPosInt(kp.id) || isStr(kp.id))) err(kpp, 'id is required');
        else {
          const key = String(kp.id);
          if (kps.has(key)) err(kpp, `duplicate key point id ${key}`);
          else kps.set(key, kp);
          const t = typeof kp.id;
          if (!kpIdTypes.has(t)) kpIdTypes.set(t, []);
          if (!kpIdTypes.get(t).includes(lesson.id)) kpIdTypes.get(t).push(lesson.id);
        }
        if (!isStr(kp.text)) err(kpp, 'text is required');
        if (kp.tier === undefined) missingTier += 1;
        else if (!['core', 'extra'].includes(kp.tier)) err(kpp, 'tier must be "core" or "extra"');
        if (!Array.isArray(kp.coveredBy) || kp.coveredBy.length === 0) {
          err(kpp, 'coveredBy must list at least one variant id (a point nobody teaches cannot be quizzed)');
        } else {
          kp.coveredBy.forEach((vid) => {
            if (!variants.has(vid)) err(kpp, `coveredBy refers to unknown variant "${vid}"`);
          });
        }
      });
    }

    if (missingTier) warn(lp, `${missingTier} key point(s) have no tier (core/extra); they are treated as core`);

    // --- every variant should teach something ---
    for (const [vid] of variants) {
      const covered = [...kps.values()].filter((kp) => Array.isArray(kp.coveredBy) && kp.coveredBy.includes(vid));
      if (covered.length === 0) err(lp, `variant "${vid}" covers no key points`);
    }

    // --- quiz pools ---
    for (const [vid, v] of variants) {
      const pool = v.quizPool;
      const vp = `${lp} variant "${vid}" quizPool`;
      if (!isObj(pool) || !Array.isArray(pool.fallbackQuestions)) {
        err(vp, 'fallbackQuestions array is required');
        continue;
      }
      const qs = pool.fallbackQuestions;
      if (qs.length < 3) err(vp, `needs at least 3 questions, has ${qs.length}`);
      const tested = new Set();
      qs.forEach((q, qi) => {
        const qp = `${vp} question[${qi}]${isObj(q) && q.id ? ` "${q.id}"` : ''}`;
        if (!isObj(q)) return err(qp, 'must be an object');
        if (!isStr(q.id)) err(qp, 'id is required');
        else if (questionIds.has(q.id)) err(qp, 'duplicate question id');
        else questionIds.add(q.id);
        if (!isStr(q.question)) err(qp, 'question text is required');
        if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6 || !q.options.every(isStr))
          err(qp, 'options must be 2-6 non-empty strings');
        else if (new Set(q.options.map((o) => o.trim().toLowerCase())).size !== q.options.length)
          err(qp, 'options must be different from each other');
        if (!isInt(q.answerIndex) || !Array.isArray(q.options) || q.answerIndex < 0 || q.answerIndex >= q.options.length)
          err(qp, 'answerIndex must point at one of the options');
        if (!isStr(q.explanation)) err(qp, 'explanation is required');

        // question -> key point mapping
        const kp = kps.get(String(q.keyPoint));
        if (!kp) err(qp, `keyPoint ${q.keyPoint} does not exist in this lesson`);
        else {
          tested.add(String(q.keyPoint));
          if (!kp.coveredBy.includes(vid))
            err(qp, `tests key point ${q.keyPoint}, which variant "${vid}" does not cover`);
          if (kp.tier && q.tier && q.tier !== kp.tier)
            warn(qp, `tier "${q.tier}" differs from key point ${q.keyPoint} tier "${kp.tier}"`);
        }

        // evidence
        if (!isObj(q.evidence)) return err(qp, 'evidence is required (where the answer can be checked)');
        if (v.type === 'video') validateVideoEvidence(q.evidence, v, qp);
        if (v.type === 'task') {
          const stepCount = Array.isArray(v.steps) ? v.steps.length : 0;
          if (!isPosInt(q.evidence.taskStep) || q.evidence.taskStep > stepCount)
            err(qp, `evidence.taskStep must be between 1 and ${stepCount}`);
        }
      });
      // coverage: each point this variant teaches should have a question
      for (const [key, kp] of kps) {
        if (kp.coveredBy && kp.coveredBy.includes(vid) && !tested.has(key))
          warn(vp, `key point ${key} is covered by this variant but has no question`);
      }
    }

    // --- further watching ---
    if (lesson.furtherWatching !== undefined) {
      if (!Array.isArray(lesson.furtherWatching)) err(lp, 'furtherWatching must be an array');
      else lesson.furtherWatching.forEach((f, fi) => {
        const fp = `${lp} furtherWatching[${fi}]`;
        if (!isObj(f)) return err(fp, 'must be an object');
        if (!VIDEO_ID.test(f.videoId || '')) err(fp, 'videoId must be 11 characters (letters, digits, - or _)');
        if (!isStr(f.title)) err(fp, 'title is required');
        if (!isStr(f.channel)) err(fp, 'channel is required');
        if (!isPosInt(f.durationSec)) err(fp, 'durationSec must be a positive integer');
        checkViews(f, fp);
      });
    }

    // --- format coverage: every learning style resolves to something ---
    const fallbacks = isObj(lesson.formatFallbacks) ? lesson.formatFallbacks : {};
    const soon = Array.isArray(lesson.formatComingSoon) ? lesson.formatComingSoon : [];
    for (const f of FORMATS) {
      const direct = [...variants.values()].some((v) => Array.isArray(v.formats) && v.formats.includes(f));
      if (direct) {
        if (soon.includes(f)) warn(lp, `format "${f}" has its own variant but is listed in formatComingSoon`);
        continue;
      }
      if (!fallbacks[f]) err(lp, `format "${f}" has no variant and no formatFallbacks entry`);
      else if (!variants.has(fallbacks[f])) err(lp, `formatFallbacks.${f} points at unknown variant "${fallbacks[f]}"`);
      else if (!soon.includes(f)) warn(lp, `format "${f}" falls back to "${fallbacks[f]}" but is not in formatComingSoon`);
    }
    Object.keys(fallbacks).forEach((f) => { if (!FORMATS.includes(f)) err(lp, `formatFallbacks has unknown format "${f}"`); });
    soon.forEach((f) => { if (!FORMATS.includes(f)) err(lp, `formatComingSoon has unknown format "${f}"`); });
  }

  // ---------- helpers ----------
  function checkViews(src, p) {
    if (src.viewsAtReview !== undefined && src.viewsAtReview !== null) {
      if (!isInt(src.viewsAtReview) || src.viewsAtReview < 0) err(p, 'viewsAtReview must be a non-negative integer');
      if (!isDate(src.viewsCheckedOn)) warn(p, 'viewsAtReview is set but viewsCheckedOn is missing, so the number has no date');
    }
    if (src.uploadedYear !== undefined && (!isInt(src.uploadedYear) || src.uploadedYear < 2005 || src.uploadedYear > 2100))
      err(p, 'uploadedYear must be a year such as 2015');
  }

  function validateVideoVariant(v, vp) {
    const s = v.source;
    if (!isObj(s)) return err(vp, 'source is required');
    if (!VIDEO_ID.test(s.videoId || '')) err(vp, 'source.videoId must be 11 characters (letters, digits, - or _)');
    if (!isStr(s.title)) err(vp, 'source.title is required');
    if (!isStr(s.channel)) err(vp, 'source.channel is required');
    if (!isPosInt(s.durationSec)) err(vp, 'source.durationSec must be a positive integer');
    checkViews(s, `${vp} source`);

    const total = isPosInt(s.durationSec) ? s.durationSec : Infinity;
    const segs = Array.isArray(v.segments) ? v.segments : [];
    const skipped = Array.isArray(v.skippedRanges) ? v.skippedRanges : [];
    if (segs.length === 0) return err(vp, 'segments must list what the learner watches (use the full video if no part is skipped)');

    const check = (list, name) =>
      list.forEach((r, i) => {
        const rp = `${vp} ${name}[${i}]`;
        if (!isObj(r) || !isInt(r.startSec) || !isInt(r.endSec)) return err(rp, 'needs integer startSec and endSec');
        if (r.startSec < 0 || r.endSec <= r.startSec) err(rp, 'endSec must be greater than startSec (and start >= 0)');
        if (r.endSec > total) err(rp, `endSec ${r.endSec} is past the end of the video (${total}s)`);
      });
    check(segs, 'segments');
    check(skipped, 'skippedRanges');

    // segments must not overlap
    const sorted = segs.filter((r) => isObj(r) && isInt(r.startSec) && isInt(r.endSec)).sort((a, b) => a.startSec - b.startSec);
    for (let i = 1; i < sorted.length; i++)
      if (sorted[i].startSec < sorted[i - 1].endSec) err(vp, `segments overlap around ${sorted[i].startSec}s`);

    // durationMin = watched time, rounded UP
    const watched = sorted.reduce((sum, r) => sum + (r.endSec - r.startSec), 0);
    const expected = Math.ceil(watched / 60);
    if (isPosInt(v.durationMin) && v.durationMin !== expected)
      err(vp, `durationMin is ${v.durationMin} but the watched segments total ${watched}s, which rounds up to ${expected} min`);
  }

  function validateVideoEvidence(ev, v, qp) {
    const s = v.source || {};
    if (ev.videoId !== s.videoId) err(qp, `evidence.videoId "${ev.videoId}" is not this variant's video "${s.videoId}"`);
    if (!isInt(ev.startSec) || ev.startSec < 0) return err(qp, 'evidence.startSec must be a non-negative integer');
    if (isInt(ev.endSec) && ev.endSec < ev.startSec) err(qp, 'evidence.endSec is before startSec');
    if (isPosInt(s.durationSec) && ev.startSec > s.durationSec) err(qp, `evidence.startSec ${ev.startSec}s is past the end of the video`);
    // the answer must be inside something the learner actually watches
    const segs = Array.isArray(v.segments) ? v.segments : [];
    const end = isInt(ev.endSec) ? ev.endSec : ev.startSec;
    const inside = segs.some((r) => isObj(r) && ev.startSec >= r.startSec && end <= r.endSec);
    if (!inside) err(qp, `evidence ${ev.startSec}-${end}s is outside the watched segments, so a learner may never see the answer`);
  }

  function validateTaskVariant(v, vp) {
    if (!isStr(v.title)) err(vp, 'title is required');
    if (!Array.isArray(v.steps) || v.steps.length === 0 || !v.steps.every(isStr))
      return err(vp, 'steps must be a non-empty array of strings');
    const n = v.steps.length;
    (Array.isArray(v.guideClips) ? v.guideClips : []).forEach((c, i) => {
      const cp = `${vp} guideClips[${i}]`;
      if (!isObj(c)) return err(cp, 'must be an object');
      const steps = parseForSteps(c.forSteps);
      if (!steps) err(cp, 'forSteps must look like "2", "1-3", "4 and 7" or "4 (hyperlinks)"');
      else if (steps.some((x) => x < 1 || x > n)) err(cp, `forSteps "${c.forSteps}" is outside steps 1-${n}`);
      if (!VIDEO_ID.test(c.videoId || '')) err(cp, 'videoId must be 11 characters');
      if (!isInt(c.startSec) || !isInt(c.endSec) || c.endSec <= c.startSec) err(cp, 'needs startSec < endSec (integers)');
    });
  }

  return { errors, warnings };
}

export { validateCatalog, parseForSteps, FORMATS };
