/**
 * Progressively enhances the form to prevent multiple submissions and, if POST, avoid PRG pattern history pollution.
 *
 * To handle returning data, add a `form-response` event listener on the form in question.
 *
 * A request that gets no JSON answer (offline, or an error page in between)
 * shows the `generic` error toast; an answer brings its own via `X-Toast`.
 *
 * An enhanced form is `aria-busy` while its request is under way, which
 * also keeps the page from reloading onto a new build meanwhile
 * (`lib/client/serviceWorker.ts`).
 *
 * @module
 */

document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;

  // Prevent further submissions
  const submitButtons = form.querySelectorAll<
    HTMLButtonElement | HTMLInputElement
  >(
    'button[type="submit"], input[type="submit"]',
  );
  submitButtons.forEach((button) => button.disabled = true);

  // Only do progressive enhancement for POST requests
  if (form.method.toLowerCase() !== "post") return;
  // Only do progressive enhancement if opted in
  if (!form.hasAttribute("enhance")) return;

  // Prevent default form submission to avoid history pollution
  event.preventDefault();

  const body = new FormData(form);
  form.setAttribute("aria-busy", "true");
  try {
    const response = await fetch(form.action, {
      body,
      method: "POST",
      headers: { Accept: "application/json" },
    });
    // Panic for non-json content
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error("Form submission returned non-JSON data", {
        cause: response,
      });
    }

    const data = await response.json() as unknown;

    // Render the toast if header is present
    const toastKey = response.headers.get("X-Toast");
    if (toastKey) dispatchEvent(new CustomEvent("toast", { detail: toastKey }));

    const detail = { success: response.ok, data };
    form.dispatchEvent(new CustomEvent("form-response", { detail }));
  } catch (error) {
    console.error("Error submitting form:", error);
    dispatchEvent(new CustomEvent("toast", { detail: "generic" }));
    const detail = { success: false, data: null };
    form.dispatchEvent(new CustomEvent("form-response", { detail }));
  } finally {
    // Re-enable submissions
    submitButtons.forEach((button) => button.disabled = false);
    form.removeAttribute("aria-busy");
  }
});
