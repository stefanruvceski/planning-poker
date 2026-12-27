/** Copy to the clipboard. False if the browser refused, in which case the text
 *  was offered for copying by hand. */
export async function copyText(text: string, promptLabel: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    // navigator.clipboard only exists in secure contexts, so a plain-http
    // preview would otherwise get a button that does nothing.
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;top:0;opacity:0";
    // Inside an open dialog, or the page behind it would be the only place left
    // to focus - and that is inert.
    (document.querySelector("dialog[open]") ?? document.body).appendChild(field);
    field.select();
    const copied = document.execCommand("copy");
    field.remove();
    if (copied) return true;
  } catch {
    // Refused (permission, unfocused document) - fall through.
  }
  window.prompt(promptLabel, text);
  return false;
}
