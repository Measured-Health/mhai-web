// "Paste your clinical notes" switched off while the page was open (core
// answered 404): the box stays hidden for the rest of this sign-in, so a
// later render or a remounted form never brings it back. Keyed by the
// signed-in user object, which a new sign-in replaces; memory only, and it
// holds no notes.
const off = new WeakSet<object>();

export const notesSwitchedOff = (who: object | null | undefined) =>
  who != null && off.has(who);

export function switchNotesOff(who: object | null | undefined) {
  if (who != null) off.add(who);
}
