/**
 * School exams and board exams are separate goals (owner, 16 Nov 2026). A course's stages hold both: MBBS
 * lists MB1–MB4 beside NPMCN, WACP, WACS, PLAB (GMC) and USMLE, and BPT lists 200L–500L beside MRTBN. A user's
 * track is the stages that go with the exam they sit: the same board's exams for a board candidate (USMLE Step 1 →
 * Steps 1, 2 CK, 3), the school's own stages for a school user (MB3 → MB1–MB4, never a board). Goals, the MB
 * lanes and the exam switcher all read it, so no surface mixes the two.
 *
 * `boards` maps each choosable stage to its board, null for a school stage (catalog_stages.board). An exam missing
 * from it (a catalogue that failed to load, an old profile) still belongs to its own track, so a user never loses
 * the exam they sit.
 */
export function trackOf(all: readonly string[], boards: Readonly<Record<string, string | null>>, exam: string): readonly string[] {
  const mine = boards[exam] ?? null;
  const out = mine ? Object.keys(boards).filter((s) => boards[s] === mine) : all.filter((s) => !boards[s]);
  return out.includes(exam) ? out : [...out, exam];
}
