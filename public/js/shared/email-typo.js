// "Did you mean …@gmail.com?" for addresses with a common typo in the
// domain (2 Dec 2026: a near-buyer signed up as …@yahoo.con and could never
// get an email from us). Only a suggestion: the address is never changed
// unless the person taps it.

const KNOWN = [
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "rocketmail.com", "hotmail.com", "outlook.com",
  "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "comcast.net", "att.net",
  "verizon.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "proton.me", "protonmail.com",
  "mail.com", "email.com", "gmx.com", "zoho.com", "yahoo.co.uk", "hotmail.co.uk", "btinternet.com",
  // Real company domains one letter from a provider's name.
  "cloud.com", "wahoo.com",
];
const KNOWN_SET = new Set(KNOWN);
// Mail providers' names, for "gmial", "hotmial", "outlok"… (short names such
// as "me" or "aol" are left alone: one letter off is too often another real
// domain).
const NAMES = ["gmail", "yahoo", "hotmail", "outlook", "icloud", "comcast", "verizon", "sbcglobal", "bellsouth", "protonmail", "googlemail"];
const NAME_TLD = { comcast: "net", verizon: "net", sbcglobal: "net", bellsouth: "net" };
// Endings that are almost always ".com" mistyped.
const TLD_TYPOS = { con: "com", cmo: "com", ocm: "com", vom: "com", xom: "com", cpm: "com", cim: "com", c0m: "com", comm: "com", coom: "com", ccom: "com", coml: "com", cm: "com", om: "com", co: "com", nte: "net", ner: "net", nett: "net" };
// Of those, the ones that are not real endings, so they are fixed for any
// domain (".co", ".cm" and ".om" are countries' endings: only fixed for a
// known provider).
const SURE_TLD = new Set(["con", "cmo", "ocm", "vom", "xom", "cpm", "cim", "c0m", "comm", "coom", "ccom", "coml", "nte", "ner", "nett"]);
// Every known domain's first part ("ymail", "live"…) is left as typed.
const KNOWN_NAMES = new Set(KNOWN.map((d) => d.split(".")[0]));

// Edits between two short strings (insert, delete, change, or swap two
// neighbouring letters).
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

// The corrected address, or "" when there is nothing to suggest.
export function emailSuggestion(address) {
  const m = /^([^\s@]+)@([^\s@]+)$/.exec(String(address || "").trim());
  if (!m) return "";
  const [, local, typed] = m;
  const domain = typed.toLowerCase();
  if (KNOWN_SET.has(domain)) return "";
  const dot = domain.indexOf(".");
  if (dot < 1) return "";
  let name = domain.slice(0, dot);
  let tld = domain.slice(dot + 1);
  // A known provider's name, one or two letters off (one for short names).
  if (!KNOWN_NAMES.has(name)) {
    const close = NAMES.find((n) => distance(name, n) <= (n.length >= 8 ? 2 : 1));
    if (close) name = close;
  }
  const typedTld = tld;
  if (TLD_TYPOS[tld]) tld = NAME_TLD[name] || TLD_TYPOS[tld];
  const fixed = `${name}.${tld}`;
  if (fixed === domain) return "";
  // Only suggest a known provider's address, or an ending that can't be
  // right ("company.con" → "company.com").
  const endingOnly = name === domain.slice(0, dot) && SURE_TLD.has(typedTld);
  if (!KNOWN_SET.has(fixed) && !endingOnly) return "";
  return `${local}@${fixed}`;
}
