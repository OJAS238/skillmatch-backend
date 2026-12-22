// What the learner's browser is allowed to see about a lesson (Day 11).
// Built from the reviewed catalog. Quiz pools, answers and internal review notes are NEVER included:
// quizzes are graded on the server (Days 17-18), so answers must not travel with the path.

const minutes = (sec) => Math.max(1, Math.ceil(sec / 60));

function publicVideoInfo(src) {
  return {
    videoId: src.videoId,
    title: src.title,
    channel: src.channel,
    language: src.language,
    uploadedYear: src.uploadedYear,
    viewsAtReview: src.viewsAtReview ?? null,
    viewsCheckedOn: src.viewsCheckedOn ?? null,
  };
}

/** One variant (a video to watch or a hands-on task) without any quiz data. */
export function toPublicVariant(v) {
  const base = { id: v.id, type: v.type, formats: v.formats, durationMin: v.durationMin, caveats: v.caveats ?? null };
  if (v.type === 'video') {
    return {
      ...base,
      language: v.language ?? v.source.language ?? null,
      whySelected: v.whySelected ?? null,
      sessionHint: v.sessionHint ?? null,
      video: publicVideoInfo(v.source),
      // the parts of the video the learner is asked to watch
      segments: v.segments.map((s) => ({ label: s.label, startSec: s.startSec, endSec: s.endSec })),
    };
  }
  return {
    ...base,
    title: v.title,
    steps: v.steps,
    guideClips: (v.guideClips || []).map((c) => ({
      stepNumbers: c.stepNumbers, // numbers parsed by the catalog loader
      label: c.forSteps,
      videoId: c.videoId,
      startSec: c.startSec,
      endSec: c.endSec,
    })),
  };
}

/** Optional extra videos beyond the lesson's goals. */
export function toPublicExtra(f) {
  return {
    ...publicVideoInfo(f),
    durationMin: minutes(f.durationSec),
    why: f.why ?? null,
    caveats: f.caveats ?? null,
  };
}

/** The resources attached to one lesson in a learner's path. */
export function toPublicResources(lesson) {
  return {
    goals: lesson.goals,
    variants: lesson.variants.map(toPublicVariant),
    furtherWatching: (lesson.furtherWatching || []).map(toPublicExtra),
    formatComingSoon: lesson.formatComingSoon || [],
  };
}