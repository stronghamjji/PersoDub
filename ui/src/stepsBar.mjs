// The tools a Home card's video went through, beside the open job's name
// (owner, 2026-11-27: a video taken on from tool to tool is one card): each
// a way to that result, the open one lit. A card of one tool shows nothing;
// its languages are the language row's (ui/src/languageRow.mjs).
import { t } from "./i18n.mjs";
import { escapeHtml } from "./format.mjs";
import { projectKey, languageLabel } from "./languageRow.mjs";
import { KIND_WORD, cardKind, cardSteps } from "./homeScreen.mjs";

/** `jobs` newest first, as GET /api/dub/jobs lists them; "" when there is nothing to show. */
/** True when the bar's tools must give up their words: the open step does not fit in the room the steps have,
 *  or the project's name does not fit in its own (Spanish at 960 wide: the name cut to one letter, 2026-12-30).
 *  A long language's tool names took all of it (Portuguese at 1030 wide: steps 0 wide; Windows, 2026-12-17).
 *  Widths in px, measured with the tools' words showing. Other steps are a wheel away, so they do not count. */
export const toolsCrowd = ({ stepsRoom, openStep, nameRoom = 0, name = 0 }) => (openStep > 0 && stepsRoom < openStep) || nameRoom < name;

export function stepsHtml(openId, jobs, langName) {
  const open = (jobs || []).find((j) => j.id === openId);
  if (!open) return "";
  const members = jobs.filter((j) => projectKey(j) === projectKey(open));
  if (cardSteps(members).length < 2) return "";
  return [...members].reverse().map((j) => {
    const kind = cardKind(j);
    const word = kind === "dub" && j.language_code ? `${t("Dubbing")} · ${languageLabel(j, langName)}` : t(KIND_WORD[kind]);
    return `<button class="topbar-step${j.id === open.id ? " on" : ""}" type="button" id="topbarStep-${escapeHtml(j.id)}" data-press="topbar_step_${kind}" data-job="${escapeHtml(j.id)}">${escapeHtml(word)}</button>`;
  }).join('<span class="topbar-step-sep" aria-hidden="true">›</span>');
}
