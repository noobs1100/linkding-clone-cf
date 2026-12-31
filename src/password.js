// This key is a password equivalent. Send it only over HTTPS, never log it,
// and persist only the separately domain-separated server verifier.
export const iterations = 600000;
export const hex = (b) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
export async function passwordKey(password, salt, rounds = iterations) {
  const encode = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey(
    "raw", encode(password), "PBKDF2", false, ["deriveBits"],
  );
  return hex(await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: encode(salt), iterations: rounds,
  }, key, 256));
}
export async function verifier(key) {
  const data = new TextEncoder().encode("linkding:v2:" + key);
  return "v2:" + hex(await crypto.subtle.digest("SHA-256", data));
}
