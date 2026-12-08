// "Edit and resend": the consultation form, pre-filled with exactly what was
// entered for a question (the `?edit=` path of the home page).

let opened = 0;

/**
 * The address of the pre-filled form for question `id`. `n` (a counter, no
 * patient data) makes each Edit and resend a fresh form, even when Next
 * kept the page from an earlier edit of the same question; Back and Forward
 * to the same address keep what was being typed.
 */
export function editHref(id: string): string {
  opened += 1;
  return `/?edit=${encodeURIComponent(id)}&n=${opened}`;
}

/** Under the heading of the pre-filled form. */
export const EDIT_NOTE =
  "Filled in with exactly what you entered. Correct anything and send it again; the earlier answer stays in your history.";
