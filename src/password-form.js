import { hex, passwordKey } from "./password.js";

// Turbo can replace the form without reloading this script.
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!form.matches("form[data-password-salt]")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (form.dataset.busy) return;
  const fields = form.elements;
  const next = fields.new_password1;
  if (next && (next.value.length < 12 || next.value !== fields.new_password2.value)) {
    const confirm = fields.new_password2;
    confirm.setCustomValidity("Use at least 12 characters and enter the same password twice.");
    confirm.reportValidity();
    confirm.addEventListener("input", () => confirm.setCustomValidity(""), {once:true});
    next.addEventListener("input", () => confirm.setCustomValidity(""), {once:true});
    return;
  }
  form.dataset.busy = "1";
  try {
    const params = {
      proof: await passwordKey((fields.password || fields.old_password).value, form.dataset.passwordSalt),
    };
    if (next) {
      params.new_salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      params.new_proof = await passwordKey(next.value, params.new_salt);
    }
    for (const input of form.querySelectorAll('input[type="password"]'))
      input.disabled = true;
    for (const [name, value] of Object.entries(params)) {
      const hidden = document.createElement("input");
      Object.assign(hidden, {type:"hidden",name,value});
      hidden.dataset.derived = "";
      form.append(hidden);
    }
    form.submit();
  } catch {
    delete form.dataset.busy;
    window.alert("Password processing requires Web Crypto. Open Linkding over HTTPS and reload the page.");
  }
}, true);

// Back/forward cache can restore the page as it was mid-submit: make it usable again.
window.addEventListener("pageshow", () => {
  for (const form of document.querySelectorAll("form[data-password-salt]")) {
    delete form.dataset.busy;
    for (const input of form.querySelectorAll('input[type="hidden"][data-derived]')) input.remove();
    for (const input of form.querySelectorAll('input[type="password"]')) {
      input.disabled = false;
      input.value = "";
    }
  }
});
