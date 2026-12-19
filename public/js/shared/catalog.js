// Shared by the browser and the server. Backdrops and wardrobe are combined
// into "looks"; each look becomes one prompt for the image model.

export const BACKDROPS = [
  {
    id: "studio-gray",
    name: "Studio Gray",
    blurb: "Seamless gray paper, soft key light",
    prompt:
      "a seamless mid-grey paper backdrop with a soft, graduated glow behind the head that falls off smoothly to deep charcoal at the edges",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level; a white reflector camera-right for gentle fill (about a 2:1 ratio); a soft strip light behind the subject for a subtle rim on the hair and shoulders so they separate cleanly from the background",
    tones: ["#3b3f45", "#1d2025"],
  },
  {
    id: "glass-office",
    name: "Glass Office",
    blurb: "Bright modern office, creamy bokeh",
    prompt:
      "a bright, modern glass-walled office rendered as soft, creamy bokeh at f/2, with hints of windows, light and plants but nothing sharp or distracting and no legible text or logos",
    light:
      "soft, diffused window daylight from camera-left as the key, balanced with gentle fill so both sides of the face are well exposed; the background sits about one stop brighter than the face but keeps its detail and is never blown out",
    tones: ["#c9d3d6", "#8e9ea4"],
  },
  {
    id: "city-terrace",
    name: "City Terrace",
    blurb: "Rooftop, golden hour skyline",
    prompt:
      "an outdoor rooftop terrace at golden hour, with a city skyline far behind, softly out of focus",
    light:
      "the low sun behind and to one side of the subject as a warm rim light on the hair and shoulders, while a large diffused reflector lights the face evenly from the front; the face is correctly exposed and the sky keeps its warm colour and detail (never blown out to white)",
    tones: ["#e0b98a", "#8a6a55"],
  },
  {
    id: "library",
    name: "Library",
    blurb: "Warm wood and bookshelves",
    prompt:
      "a warm, wood-panelled library with bookshelves softly out of focus and a table lamp glowing in the background",
    light:
      "soft window light from camera-left as the key with warm tungsten practicals in the background; rich but natural colour, with no orange cast on the skin",
    tones: ["#7a5a42", "#3a2a20"],
  },
  {
    id: "studio-white",
    name: "Studio White",
    blurb: "Clean high-key, crisp and bright",
    prompt:
      "a clean, bright white seamless studio backdrop, evenly lit to a pure white-to-very-light-grey, with no visible edges or props",
    light:
      "high-key clamshell lighting: a large beauty dish or octabox slightly above the face and a reflector below for soft, even, flattering light with minimal shadows; crisp and airy",
    tones: ["#f4f2ee", "#d9d6d0"],
  },
  {
    id: "botanical",
    name: "Botanical",
    blurb: "Soft greenery, natural light",
    prompt:
      "lush green foliage and plants softly out of focus, fresh and natural",
    light:
      "open-shade natural light with a soft reflector for fill; natural skin tones with no green colour cast on the face",
    tones: ["#9bb08c", "#4d6446"],
  },
  // Solid studio colors (owner, 17 Dec): muted shades on seamless paper,
  // lit like Studio Gray. `color` puts them in their own row in the pickers.
  {
    id: "slate-blue",
    name: "Slate Blue",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless muted slate-blue studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#7b8ea3", "#4e5f72"],
  },
  {
    id: "soft-navy",
    name: "Soft Navy",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless soft, deep dusty navy studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#4f5d78", "#2c3548"],
  },
  {
    id: "sage",
    name: "Sage",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless soft sage-green studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#a7b29a", "#78846e"],
  },
  {
    id: "olive",
    name: "Olive",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless muted olive-green studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#8a8966", "#5c5b41"],
  },
  {
    id: "taupe",
    name: "Warm Taupe",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless warm greige taupe studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#b2a395", "#83746a"],
  },
  {
    id: "dusty-rose",
    name: "Dusty Rose",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless muted dusty-rose studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#c4a6a1", "#977874"],
  },
  {
    id: "clay",
    name: "Soft Clay",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless muted terracotta clay studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#b68f7c", "#86655a"],
  },
  {
    id: "warm-gray",
    name: "Warm Gray",
    blurb: "Solid studio color",
    color: true,
    prompt:
      "a seamless soft, warm mid-grey studio paper backdrop with a gentle greige undertone, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#a29d97", "#77726d"],
  },
  // Retired 19 Dec (too close to Studio Gray; owner): no longer offered, but
  // looks already chosen with it still develop.
  {
    id: "charcoal",
    name: "Charcoal",
    blurb: "Solid studio color",
    color: true,
    retired: true,
    prompt:
      "a seamless deep matte charcoal-grey studio paper backdrop, smooth and evenly lit, with a soft, subtle glow behind the head; a calm, matte, low-saturation colour with no texture, pattern, visible edges or props",
    light:
      "classic studio lighting: a large octabox as the key light, 45 degrees to camera-left and slightly above eye level, with a white reflector camera-right for gentle fill and a soft rim light so the hair and shoulders separate cleanly from the background; the backdrop keeps its true muted colour and casts no colour onto the skin",
    tones: ["#55585d", "#2e3033"],
  },
];
// The backdrops offered in the pickers (retired ones aren't).
export const OFFERED_BACKDROPS = BACKDROPS.filter((b) => !b.retired);

export const OUTFITS = [
  { id: "navy-suit", name: "Navy Suit", prompt: "a tailored navy wool suit jacket with notch lapels over a crisp white dress shirt with the collar open (no tie); fitted shoulders and a clean, wrinkle-free drape", colors: ["#1c2a44", "#f3f1ec"] },
  { id: "charcoal-blazer", name: "Charcoal Blazer", prompt: "a tailored charcoal wool blazer with a fine visible weave over a light-blue open-collar dress shirt; sharp shoulders, symmetrical collar", colors: ["#34373c", "#bcd0e2"] },
  { id: "white-shirt", name: "Crisp White Shirt", prompt: "a crisp, well-pressed white button-up dress shirt with the top button open and a structured collar; no jacket", colors: ["#f1efea", "#f1efea"] },
  { id: "black-turtleneck", name: "Black Turtleneck", prompt: "a fitted fine-gauge black merino turtleneck with a smooth, even texture", colors: ["#151619", "#151619"] },
  { id: "camel-knit", name: "Camel Knit", prompt: "a soft camel-coloured fine-knit crew-neck sweater with a crisp white shirt collar showing at the neckline", colors: ["#b88a5a", "#f1efea"] },
  { id: "oxford", name: "Smart Casual", prompt: "a light-blue oxford button-down shirt with a navy crew-neck sweater layered over it, collar points neat and symmetrical", colors: ["#26324d", "#b8cbe3"] },
  { id: "suit-tie", name: "Suit & Tie", prompt: "a tailored charcoal wool suit with a crisp white dress shirt and a conservative silk tie in deep navy, neatly knotted and centred; sharp shoulders, pressed lapels and a clean, formal finish", colors: ["#2e3136", "#1c2a44"] },
  { id: "white-coat", name: "White Coat", prompt: "a crisp, well-fitted white physician's lab coat, clean and pressed, worn open over a light-blue collared dress shirt; no name badge, embroidery, logos, pens or stethoscope", colors: ["#f4f4f1", "#bcd0e2"] },
  { id: "scrubs", name: "Medical Scrubs", prompt: "clean, well-fitted navy-blue medical scrubs with a V-neck top; no name badge, embroidery, logos or stethoscope", colors: ["#23324f", "#23324f"] },
];

// The flow caps a single shoot so every run finishes in a few minutes.
// Free retries of a shoot's failed frames (server.js); after that it's a support case.
export const MAX_RESUMES = 3;
export const MAX_LOOKS = 4;
export const TAKES_PER_LOOK = 2;
export const MAX_SELFIES = 6;
// Photo-check scores (0-100). Under RECOMMENDED_CHECK_SCORE the check asks
// for new selfies ("retake"), but the person may go ahead anyway; under
// MIN_CHECK_SCORE a shoot can't be developed at all.
export const RECOMMENDED_CHECK_SCORE = 76;
export const MIN_CHECK_SCORE = 65;
export const MIN_SELFIES = 1;

// What each one-time package buys. A paid shoot allows MAX_LOOKS looks,
// TAKES_PER_LOOK takes each (8 headshots). `price` is what's charged;
// `listPrice` is the full price, shown crossed out beside it while packages
// are 50% off (views/price.js).
export const PACKAGES = [
  {
    id: "starter",
    name: "Starter",
    price: 14.5,
    listPrice: 29,
    shoots: 3,
    features: ["3 shoots", "Up to 24 headshots", "4 looks per shoot", "AI photo check & grading", "LinkedIn & Teams square crops"],
  },
  {
    id: "professional",
    name: "Professional",
    price: 19.5,
    listPrice: 39,
    shoots: 6,
    popular: true,
    features: ["6 shoots", "Up to 48 headshots", "4 looks per shoot", "AI photo check & grading", "LinkedIn & Teams square crops", "Our most popular package"],
  },
  {
    id: "executive",
    name: "Executive",
    price: 24.5,
    listPrice: 49,
    shoots: 12,
    features: ["12 shoots", "Up to 96 headshots", "4 looks per shoot", "AI photo check & grading", "LinkedIn & Teams square crops", "Best value per shoot", "Great for small teams"],
  },
];

// Offers on a free preview's results page (lib/preview.js): keep the one
// headshot you picked, or keep the whole shoot and add more looks to it
// (chosen after paying). Bought for one shoot, with its id (and for "keep",
// the headshot's id).
export const PREVIEW_OFFERS = [
  {
    id: "keep",
    name: "Keep your pick",
    // Half price while packages are 50% off (listPrice is the full price).
    price: 4.5,
    listPrice: 8.99,
    looks: 0,
    features: ["The one headshot you picked", "Full-resolution file", "LinkedIn, square, banner and email-signature sizes"],
  },
  {
    id: "keep-plus",
    name: "Keep them all + 2 more looks",
    price: 7.5,
    listPrice: 14.99,
    looks: 2,
    popular: true,
    features: ["Every headshot from this shoot, full resolution", "2 more looks of your choice", `${2 * TAKES_PER_LOOK} more headshots, checked and graded`],
  },
];
// "$14.50", "$29": cents only when there are some.
export const usd = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
// Packages from (the cheapest), and the team price per person (Executive).
export const FROM_PRICE = usd(Math.min(...PACKAGES.map((p) => p.price)));
const BEST_PER_SHOOT = Math.min(...PACKAGES.map((p) => p.price / p.shoots));
export const PER_PERSON = `$${BEST_PER_SHOOT.toFixed(2)}`;
// In copy: "about $2 a person".
export const ABOUT_PER_PERSON = `$${Math.round(BEST_PER_SHOOT)}`;
// What a package purchase did, for the confirmation message. `added` is the
// server's count (undefined when Stripe's webhook applied it first); shoots
// that paid off ones owed from an earlier refund aren't "added".
export function packageAddedNote(pkg, added) {
  const n = typeof added === "number" ? added : pkg.shoots;
  if (n === 0) return `the ${pkg.shoots} shoots in this package went towards the ones your account owed from an earlier refund.`;
  const owed = n < pkg.shoots ? ` (the other ${pkg.shoots - n} went towards the ones your account owed)` : "";
  return `${n} shoot${n === 1 ? "" : "s"} added to your account${owed}.`;
}
// The legacy preview offers' prices, for copy: "$4.50", "$7.50".
export const KEEP_ONE_PRICE = usd(PREVIEW_OFFERS[0].price);
export const KEEP_ALL_PRICE = usd(PREVIEW_OFFERS[1].price);
// "Keep them all" for a shoot whose pick was already bought (owner, 16 Nov):
// what was paid for the pick counts toward it, so only the difference is
// charged, but never under Stripe's smallest charge ($0.50), even when the
// picks cost more. `credit` is { cents, picks } (lib/preview.js keepCredits).
// Returns the price, the credit given and what was paid (in dollars), and the
// note shown with the price ("your $4.50 pick counted").
export const MIN_CHARGE_CENTS = 50;
export function keepPlusPrice(credit) {
  const full = Math.round(PREVIEW_OFFERS[1].price * 100);
  const paid = Math.max(0, Math.round(credit?.cents || 0));
  const off = Math.min(paid, full - MIN_CHARGE_CENTS);
  const picks = credit?.picks || 1;
  return { price: (full - off) / 100, credit: off / 100, paid: paid / 100, note: off ? `your ${usd(paid / 100)} pick${picks === 1 ? "" : "s"} counted` : "" };
}
// In the browser: that shoot's credit as the server sends it with the account
// (user.keepCredit); from a server that doesn't send it, estimated from the
// headshots kept there at the "Keep your pick" price. The checkout's own
// price (server) is what's charged.
export const keepCreditFor = (user, shootId) => {
  if (user?.keepCredit) return user.keepCredit[shootId] || null;
  const picks = user?.kept?.[shootId]?.length || 0;
  return picks ? { cents: picks * Math.round(PREVIEW_OFFERS[0].price * 100), picks } : null;
};
export const offerFor = (id) => PACKAGES.find((p) => p.id === id) || PREVIEW_OFFERS.find((p) => p.id === id) || null;
export const isPreviewOffer = (id) => PREVIEW_OFFERS.some((p) => p.id === id);

export function lookFor(backdropId, outfitId) {
  const backdrop = BACKDROPS.find((b) => b.id === backdropId);
  const outfit = OUTFITS.find((o) => o.id === outfitId);
  if (!backdrop || !outfit) return null;
  return { id: `${backdrop.id}__${outfit.id}`, backdrop, outfit };
}

// How finished headshots download. Every headshot is always available in both
// shapes; this only sets the default for the download buttons.
export const PHOTO_FORMATS = [
  { id: "portrait", name: "Portrait 3:4", blurb: "Full-resolution, for websites, print, business cards and résumés" },
  { id: "square", name: "Square 1:1", blurb: "Framed for round profile photos on LinkedIn, Teams, Slack and social media" },
  { id: "both", name: "Both", blurb: "Each headshot as a portrait and a square" },
];
export const DEFAULT_PHOTO_FORMAT = "both";
export const photoFormat = (id) => (PHOTO_FORMATS.some((f) => f.id === id) ? id : DEFAULT_PHOTO_FORMAT);
