import type { MediaType } from '../domain/media.js';

/**
 * Parses retail product names from UPC databases, e.g.
 * "The Matrix [4K UHD + Blu-ray] (Steelbook)" or "Mario Kart 8 Deluxe - Nintendo Switch".
 */
export interface ParsedTitle {
  title: string;
  year: number | null;
  format: string | null;
  /** All video formats mentioned, best first (combo packs list several). */
  formats: string[];
  /** Normalized edition markers, e.g. "Steelbook", "Collector's Edition". */
  markers: string[];
  seasons: number[];
  completeSeries: boolean;
  platform: string | null;
  /** Toys-to-life line ("amiibo", "Skylanders"...), when named. */
  toyLine: string | null;
  /** Toys-to-life series, e.g. "The Legend of Zelda" from "Link amiibo - The Legend of Zelda Series". */
  series: string | null;
  /** Guessed media type, or null when nothing in the name says. */
  type: MediaType | null;
}

const VIDEO_FORMATS: [RegExp, string][] = [
  [/\b(4k(\s*ultra\s*hd)?|ultra\s*hd(\s*blu-?ray)?|uhd)\b/i, '4k_uhd'],
  [/\b3d\s*blu-?ray\b|\bblu-?ray\s*3d\b/i, 'bluray_3d'],
  [/\bhd[\s-]?dvd\b/i, 'hd_dvd'],
  [/\bblu-?ray\b|\bbd\b/i, 'bluray'],
  [/\bdvd\b/i, 'dvd'],
  [/\bvhs\b/i, 'vhs'],
  [/\blaser\s*disc\b/i, 'laserdisc'],
  [/\bumd\b/i, 'umd'],
];

/**
 * Collected comic editions, as comic shops abbreviate them ("Sc" softcover, "TP" / "TPB",
 * "HC"). Only looked for when no disc or record format is named.
 */
const COMIC_FORMATS: [RegExp, string][] = [
  [/\bomnibus\b/i, 'omnibus'],
  [/\bhc\b/i, 'hardcover'],
  [/\b(tpb|tp|sc|graphic\s*novel)\b/i, 'trade_paperback'],
];

// Retail noise that is never part of a title: "20% Off", "Dixon Van Fleet 1st Printing".
const RETAIL_NOISE = /\b\d{1,2}\s*%\s*off\b/gi;
const PRINTING = /\b(\d{1,2})(?:st|nd|rd|th)\s*print(?:ing)?\b/i;

const MUSIC_FORMATS: [RegExp, string][] = [
  [/\b7["”]|\b7[\s-]?inch\b/i, 'vinyl_7'],
  [/\b10["”]|\b10[\s-]?inch\b/i, 'vinyl_10'],
  [/\b12["”]|\b12[\s-]?inch\b/i, 'vinyl_12'],
  [/\bvinyl\b|\blp\b/i, 'vinyl_lp'],
  [/\bcassette\b/i, 'cassette'],
  [/\bminidisc\b/i, 'minidisc'],
  [/\b(audio\s*)?cd\b|\bcompact\s*disc\b/i, 'cd'],
];

/** Display name, then patterns. Order matters: more specific first. */
const PLATFORMS: [string, RegExp][] = [
  ['Nintendo Switch 2', /\bswitch\s*2\b/i],
  ['Nintendo Switch', /\b(nintendo\s*)?switch\b/i],
  ['Nintendo 3DS', /\b(nintendo\s*)?3ds\b/i],
  ['Nintendo DS', /\b(nintendo\s*)?ds\b/i],
  ['Wii U', /\bwii\s*u\b/i],
  ['Wii', /\bwii\b/i],
  ['GameCube', /\bgame\s*cube\b|\bngc\b/i],
  ['Nintendo 64', /\bn(intendo\s*)?64\b/i],
  ['Super Nintendo', /\bsnes\b|\bsuper\s*nintendo\b/i],
  ['NES', /\bnes\b/i],
  ['Game Boy Advance', /\bgame\s*boy\s*advance\b|\bgba\b/i],
  ['Game Boy Color', /\bgame\s*boy\s*colou?r\b|\bgbc\b/i],
  ['Game Boy', /\bgame\s*boy\b/i],
  ['PlayStation 5', /\bps5\b|\bplaystation\s*5\b/i],
  ['PlayStation 4', /\bps4\b|\bplaystation\s*4\b/i],
  ['PlayStation 3', /\bps3\b|\bplaystation\s*3\b/i],
  ['PlayStation 2', /\bps2\b|\bplaystation\s*2\b/i],
  ['PlayStation Vita', /\bps\s*vita\b|\bplaystation\s*vita\b/i],
  ['PSP', /\bpsp\b/i],
  ['PlayStation', /\bps1\b|\bpsx\b|\bplaystation\b/i],
  ['Xbox Series X|S', /\bxbox\s*series\s*(x|s)\b/i],
  ['Xbox One', /\bxbox\s*one\b/i],
  ['Xbox 360', /\bxbox\s*360\b/i],
  ['Xbox', /\bxbox\b/i],
  ['Sega Genesis', /\bgenesis\b|\bmega\s*drive\b/i],
  ['Dreamcast', /\bdreamcast\b/i],
  ['Sega Saturn', /\bsaturn\b/i],
  ['PC', /\bpc\s*(dvd|cd|game)\b|\bwindows\b/i],
];

/** Toys-to-life lines, display name then pattern. */
const TOY_LINES: [string, RegExp][] = [
  ['amiibo', /\bamiibo\b/i],
  ['Skylanders', /\bskylanders?\b/i],
  ['Disney Infinity', /\bdisney\s*infinity\b/i],
  ['Lego Dimensions', /\blego\s*dimensions\b/i],
  ['Starlink', /\bstarlink\b/i],
];
const TOY_FORMATS: [RegExp, string][] = [
  [/\bstarter\s*(pack|set|kit)\b/i, 'starter_pack'],
  [/\b(play\s*set|level\s*pack|adventure\s*pack|fun\s*pack|team\s*pack|story\s*pack|expansion\s*pack)\b/i, 'playset'],
  [/\bcards?\b/i, 'nfc_card'],
];
/** Sealed trading card products. */
const SEALED_CARDS =
  /\b(booster\s*(box|pack|bundle|display)|elite\s*trainer\s*box|theme\s*deck|starter\s*deck|structure\s*deck|commander\s*deck|collector\s*box|hobby\s*box|blaster\s*box|mega\s*box|trading\s*card\s*game|tcg)\b/i;
const CONTROLLER = /\b(controller|joy-?cons?|gamepad|dualshock|dualsense|wiimote|wii\s*remote|nunchuk)\b/i;
const ACCESSORY =
  /\b(headset|charger|charging|dock|adapter|cable|memory\s*card|stand|carrying\s*case|grip|steering\s*wheel|microphone|camera|kinect|power\s*supply|battery|hdd|hard\s*drive|expansion\s*pak|rumble\s*pak|link\s*cable|light\s*gun|zapper|balance\s*board)\b/i;
const CONSOLE = /\b(console|system)\b/i;
/** Names that are always a console, whatever else the listing says. */
const HARDWARE_MODEL = /\bswitch\s*(lite|oled)\b|\b(new\s*)?[23]ds\s*xl\b|\b2ds\b|\bsteam\s*deck\b|\bgame\s*boy\s*(advance\s*)?sp\b/i;
const HANDHELD = /switch\s*lite|3ds|\bds\b|game\s*boy|psp|vita|steam\s*deck|game\s*gear/i;

/** Pattern, normalized marker. */
const MARKERS: [RegExp, string][] = [
  [/\bsteel\s*book\b/i, 'Steelbook'],
  [/\bdigibook\b/i, 'Digibook'],
  [/\bslip\s*cover\b/i, 'Slipcover'],
  [/\bcriterion\b/i, 'Criterion'],
  [/\bcollector'?s'?\s*edition\b/i, "Collector's Edition"],
  [/\blimited\s*edition\b|\blimited\b/i, 'Limited Edition'],
  [/\bspecial\s*edition\b/i, 'Special Edition'],
  [/\b(\d+(st|nd|rd|th)\s*)?anniversary(\s*edition)?\b/i, 'Anniversary Edition'],
  [/\bdirector'?s'?\s*cut\b/i, "Director's Cut"],
  [/\bextended(\s*(edition|cut))?\b/i, 'Extended Edition'],
  [/\bultimate\s*(edition|collection)\b/i, 'Ultimate Edition'],
  [/\bdeluxe\s*edition\b/i, 'Deluxe Edition'],
  [/\bgame\s*of\s*the\s*year(\s*edition)?\b|\bgoty\b/i, 'Game of the Year Edition'],
  [/\bbox\s*set\b/i, 'Box Set'],
  [/\b(best\s*buy|target|walmart|amazon)\s*exclusive\b/i, 'Retailer Exclusive'],
  [/\bcomplete\s*series\b/i, 'Complete Series'],
];

// Words that describe the package, not the title. Only stripped from the end of the title.
const TRAILING_NOISE =
  /\s*\b(widescreen|full\s*screen|fullscreen|region\s*(free|[a-c0-9])|digital(\s*(copy|code|hd))?|includes?|with|bonus|discs?|\d+\s*-?\s*disc|combo(\s*pack)?|edition|ntsc|pal|import|sealed|brand\s*new|hdr|dolby\s*vision|atmos)\s*$|\s*\+\s*$/i;

function detect<T>(table: [RegExp, T][], s: string): T[] {
  return table.filter(([re]) => re.test(s)).map(([, v]) => v);
}

/** Titles of multi-film sets: "A / B", sagas, trilogies, "Double Feature", "4-Movie Collection". */
export const MOVIE_SET =
  /\s\/\s|\bsaga\b|\b(tri|quadri|penta|hexa|septa|octa)logy\b|\b(double|triple)\s+feature\b|\b(\d+|two|three|four|five|six|seven|eight|nine)[\s-]*(movie|film)s?\b|\b(movie|film)\s+(collection|set)\b|\bgift\s+set\b/i;

/** A numbered set of a show: "Set 17", "Box Set 3", "Collection 2", "Episodes 206-218". */
const NUMBERED_SET =
  /\b(?:box\s+)?set\s*\d{1,3}\b(?!\s*-?\s*(?:disc|dvd|blu|movie|film))|\bcollection\s+\d{1,3}\b(?!\s*-?\s*(?:disc|dvd|blu|movie|film))|\bepisodes?\s+\d{1,4}\s*(?:-|–|to)\s*\d{1,4}\b/gi;

export function parseProductTitle(raw: string): ParsedTitle {
  const s = raw.replace(RETAIL_NOISE, ' ').replace(/\s+/g, ' ').trim();

  let formats = detect(VIDEO_FORMATS, s);
  // "4K UHD + Blu-ray" mentions both; "4K Blu-ray" is just 4K.
  if (formats.includes('4k_uhd') && formats.includes('bluray_3d') === false) {
    formats = ['4k_uhd', ...formats.filter((f) => f !== '4k_uhd')];
  }
  const platformHit = PLATFORMS.find(([, re]) => re.test(s));
  const platform = platformHit?.[0] ?? null;
  // Toys-to-life, card products and hardware come before games: "Nintendo Switch Pro Controller"
  // names a platform, but is not a game.
  const toyLine = TOY_LINES.find(([, re]) => re.test(s))?.[0] ?? null;
  let kind: { type: MediaType; format: string } | null = null;
  if (toyLine) kind = { type: 'toys', format: detect(TOY_FORMATS, s)[0] ?? 'figure' };
  else if (SEALED_CARDS.test(s)) kind = { type: 'cards', format: 'sealed' };
  // A console bundle mentions its controllers ("... Console with Neon Joy-Con"), so consoles go first.
  else if ((platform && CONSOLE.test(s)) || HARDWARE_MODEL.test(s)) kind = { type: 'hardware', format: HANDHELD.test(s) ? 'handheld' : 'console' };
  else if (platform && CONTROLLER.test(s)) kind = { type: 'hardware', format: 'controller' };
  else if (platform && ACCESSORY.test(s)) kind = { type: 'hardware', format: 'accessory' };
  if (kind) formats = [];
  const musicFormats = formats.length || kind ? [] : detect(MUSIC_FORMATS, s);
  const comicFormats = formats.length || musicFormats.length || platformHit || kind ? [] : detect(COMIC_FORMATS, s);
  const markers = [...new Set(detect(MARKERS, s))];
  const printing = s.match(PRINTING);
  if (printing && !formats.length) markers.push(`${ordinal(Number(printing[1]))} Printing`);

  const seasons = new Set<number>();
  for (const m of s.matchAll(/\bseasons?\s*(\d{1,2})(?:\s*(?:-|–|to|&|and)\s*(\d{1,2}))?/gi)) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i - a < 40; i++) seasons.add(i);
  }
  for (const m of s.matchAll(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:\s+(?:and|&)\s+final)?\s*season\b/gi)) {
    const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
    seasons.add(words.indexOf(m[1]!.toLowerCase()) + 1);
  }
  // Some shows number their seasons as books ("Avatar: ... The Complete Book 1 Collection").
  for (const m of s.matchAll(/\bcomplete\s+book\s*(\d{1,2})\b/gi)) seasons.add(Number(m[1]));
  const completeSeries = /\bcomplete\s*(series|collection)\b/i.test(s);
  // Anime and long-running shows are sold as numbered sets ("Naruto Shippuden: Set 17",
  // "Box Set 3", "Collection 2") or by episode range ("Episodes 206-218").
  const numberedSet = new RegExp(NUMBERED_SET.source, 'i').test(s);

  // Title: text before the first bracket, cut at a separator when the rest is package info.
  // Cut from the last separator back while what follows is package info, so a name with its
  // own colon keeps it: "Show: The Subtitle - The Complete Book 1 Collection".
  let title = s.split(/\s*[[(]/)[0] ?? s;
  for (;;) {
    const seps = [...title.matchAll(/\s*:\s+|\s+[-–|]\s+/g)];
    const sep = seps[seps.length - 1];
    if (!sep || sep.index === undefined || sep.index === 0) break;
    const rest = title.slice(sep.index + sep[0].length);
    const restIsPackaging =
      detect(VIDEO_FORMATS, rest).length > 0 ||
      detect(MUSIC_FORMATS, rest).length > 0 ||
      PLATFORMS.some(([, re]) => re.test(rest)) ||
      /\bseasons?\b|\bcomplete\b|\bmini-?series\b|\bfinal\s+season\b/i.test(rest) ||
      new RegExp(NUMBERED_SET.source, 'i').test(rest) ||
      detect(MARKERS, rest).length > 0;
    if (!restIsPackaging) break;
    title = title.slice(0, sep.index);
  }
  // A year is taken from brackets, or from the text after the title ("Blade Runner 2049" keeps its number).
  const yearMatch =
    s.match(/[([]\s*(19\d\d|20\d\d)\s*[)\]]/) ?? s.slice(title.length).match(/\b(19[3-9]\d|20[0-4]\d)\b/);
  const year = yearMatch ? Number(yearMatch[1]) : null;

  title = title.replace(NUMBERED_SET, ' ');
  for (const [re] of [...VIDEO_FORMATS, ...MUSIC_FORMATS, ...MARKERS]) title = title.replace(new RegExp(re.source, 'gi'), ' ');
  if (comicFormats.length) for (const [re] of COMIC_FORMATS) title = title.replace(new RegExp(re.source, 'gi'), ' ');
  title = title.replace(new RegExp(PRINTING.source, 'gi'), ' ');
  // A console or controller keeps the platform in its name ("Nintendo Switch Pro Controller").
  if (platformHit && kind?.type !== 'hardware') title = title.replace(new RegExp(platformHit[1].source, 'gi'), ' ');
  if (kind?.type === 'toys') title = title.replace(/\bamiibo\b/gi, ' ');
  title = title
    .replace(/\bseasons?\s*\d+(\s*(-|–|to|&|and)\s*\d+)?/gi, ' ')
    .replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:\s+(?:and|&)\s+final)?\s*season\b/gi, ' ')
    .replace(/\b(the\s+)?final\s+season\b/gi, ' ')
    .replace(/\b(the\s+)?complete\s+book\s*\d{1,2}(\s+collection)?\b/gi, ' ')
    .replace(/\bthe\s*complete\b\s*$/i, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–:,|/]+|[\s\-–:,|/]+$/g, '')
    .trim();
  for (let prev = ''; prev !== title; ) {
    prev = title;
    title = title.replace(TRAILING_NOISE, '').replace(/[\s\-–:,|/+]+$/, '').trim();
    if (platform) title = title.replace(/\s*\b(video\s*)?game\s*$/i, '').trim();
  }
  if (!title) title = s;
  // "Link amiibo - The Legend of Zelda Series": the character, then the series.
  let series: string | null = null;
  if (kind?.type === 'toys') {
    const m = /^(.+?)\s+[-–|]\s+(.+)$/.exec(title);
    if (m) [title, series] = [m[1]!.trim(), m[2]!.replace(/\s+series$/i, '').trim()];
  }

  let type: MediaType | null = null;
  if (kind) type = kind.type;
  else if (platform) type = 'game';
  // A CD or record is music even when the name mentions a series ("... TV Series Soundtrack CD").
  else if (musicFormats.length) type = 'music';
  else if (seasons.size || completeSeries || numberedSet || /\btv\s*series\b|\bfinal\s+season\b|\bmini-?series\b/i.test(s)) type = 'tv';
  else if (formats.length) type = 'movie';
  else if (comicFormats.length) type = 'comic';

  return {
    title,
    year,
    format: kind?.format ?? formats[0] ?? musicFormats[0] ?? comicFormats[0] ?? null,
    formats: formats.length ? formats : musicFormats.length ? musicFormats : comicFormats,
    markers,
    seasons: [...seasons].sort((a, b) => a - b),
    completeSeries,
    platform,
    toyLine,
    series,
    type,
  };
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
}

/** Physical format for a game platform. */
export function gameFormatForPlatform(platform: string | null): string | null {
  if (!platform) return null;
  if (/switch|3ds|\bds\b|vita/i.test(platform)) return 'card';
  if (/nes|nintendo 64|game boy|genesis|super nintendo/i.test(platform)) return 'cartridge';
  if (/psp/i.test(platform)) return 'umd';
  return 'disc';
}
