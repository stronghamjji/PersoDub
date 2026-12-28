// Several target languages at once (owner, 2026-11-24): the quick buttons
// beside the language list, and the forms for the languages after the first.
import { buildDubFormData } from "./dubApi.mjs";

// The six buttons, in this order (the languages most dubbings go into).
const QUICK = ["en", "ja", "es", "pt", "zh", "id"];

/** The quick languages the list has, by their ids. A Perso list names some
    only by region ("es-MX"): the first region stands for it. This computer's
    list has no regions. */
export function quickLanguages(available, mode) {
  const found = QUICK.map((code) => available.find((id) => id === code)
    || (mode === "perso" ? available.find((id) => id.startsWith(`${code}-`)) : undefined));
  return found.filter(Boolean);
}

/** The languages picked after pressing `code`: added, or taken away unless it is the last one. */
export function toggleTarget(list, code) {
  if (!list.includes(code)) return [...list, code];
  return list.length > 1 ? list.filter((c) => c !== code) : list;
}

/** Every language after the first, as {id, form()}: form() builds a dubbing of the same
    video that joins the first's project and takes over its transcript
    (transcript_from, app/transcript_carry.py). The Perso comparison is the
    first's alone. `modelFor(id)` is the Perso model a language is sent with,
    `choicesFor(id)` its own voice and translator ({ttsEngine, translateEngine},
    ui/src/newProject.mjs choicesFor), not the first's. */
export function otherLanguageForms(opts, targets, firstJobId, modelFor = () => opts.persoModel, choicesFor = () => ({})) {
  // Each form made when it is sent: one that cannot be built (the source
  // language picked as a target) is that language's failure alone.
  return targets.slice(1).map((id) => ({ id, form: () => buildDubFormData({
    ...opts, ...choicesFor(id), targetLang: id, persoModel: modelFor(id),
    projectId: opts.projectId || firstJobId, transcriptFrom: firstJobId,
  }) }));
}
