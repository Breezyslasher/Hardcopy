import { describe, expect, it } from 'vitest';
import { classify, isbn10to13 } from '../src/barcode/codes.js';
import { titleSimilarity } from '../src/barcode/similarity.js';
import { gameFormatForPlatform, parseProductTitle } from '../src/barcode/title-parser.js';
import { parseSourceLink } from '../src/providers/links.js';

describe('classify', () => {
  it('recognizes UPC-A and its EAN-13 form', () => {
    const c = classify('0 00000 00003 1');
    expect(c).toMatchObject({ normalized: '000000000031', kind: 'upca', valid: true, regionHint: 'NTSC-U' });
    expect(c.variants).toEqual(['000000000031', '0000000000031']);
    expect(classify('000000000032').valid).toBe(false);
  });

  it('recognizes ISBN-13 and converts ISBN-10', () => {
    expect(classify('978-0-00-000001-9')).toMatchObject({ kind: 'isbn13', valid: true, isbn13: '9780000000019' });
    expect(isbn10to13('0306406152')).toBe('9780306406157');
    expect(classify('0-306-40615-2')).toMatchObject({ kind: 'isbn10', valid: true, isbn13: '9780306406157' });
  });

  it('guesses game regions from the GS1 prefix', () => {
    expect(classify('5000000000012').regionHint).toBe('PAL');
    expect(classify('4900000000006')).toMatchObject({ kind: 'ean13', regionHint: 'NTSC-J' });
  });

  it('marks junk as unknown', () => {
    expect(classify('hello')).toMatchObject({ kind: 'unknown', valid: false });
  });
});

describe('parseProductTitle', () => {
  const cases: [string, Partial<ReturnType<typeof parseProductTitle>>][] = [
    [
      'The Matrix [4K UHD + Blu-ray] (Steelbook)',
      { title: 'The Matrix', format: '4k_uhd', markers: ['Steelbook'], type: 'movie' },
    ],
    [
      'Breaking Bad: The Complete Series (Blu-ray, 2014)',
      { title: 'Breaking Bad', year: 2014, format: 'bluray', completeSeries: true, type: 'tv' },
    ],
    ['Friends - Season 3 [DVD]', { title: 'Friends', seasons: [3], format: 'dvd', type: 'tv' }],
    ['The Office: Seasons 1-3 (DVD)', { title: 'The Office', seasons: [1, 2, 3] }],
    ['Mario Kart 8 Deluxe - Nintendo Switch', { title: 'Mario Kart 8 Deluxe', platform: 'Nintendo Switch', type: 'game' }],
    ['Halo 3 Xbox 360 Game', { title: 'Halo 3', platform: 'Xbox 360' }],
    ["Alien (1979) Collector's Edition DVD", { title: 'Alien', year: 1979, markers: ["Collector's Edition"] }],
    [
      'Blade Runner 2049 (4K Ultra HD + Blu-ray + Digital) Best Buy Exclusive SteelBook',
      { title: 'Blade Runner 2049', year: null, format: '4k_uhd', markers: ['Steelbook', 'Retailer Exclusive'] },
    ],
    ['Rumours Vinyl LP', { title: 'Rumours', format: 'vinyl_lp', type: 'music' }],
    ['Test Show TV Series Soundtrack (Complete Collection) CD', { format: 'cd', type: 'music' }],
    ['Bee Movie [DVD] Widescreen Edition', { title: 'Bee Movie', format: 'dvd' }],
    ['The Lego Movie (2014) (Blu-ray + DVD + Digital)', { title: 'The Lego Movie', year: 2014, format: 'bluray' }],
    ['Fake Trinket Figure', { title: 'Fake Trinket Figure', format: null, type: null }],
    ['Test Show: The Subtitle - The Complete Book 1 Collection', { title: 'Test Show: The Subtitle', type: 'tv', seasons: [1] }],
    ['Test Show: The Fifth and Final Season', { title: 'Test Show', type: 'tv', seasons: [5] }],
    ['Test Show: The Final Season', { title: 'Test Show', type: 'tv' }],
    ['Test Anime: Set 17', { title: 'Test Anime', type: 'tv' }],
    ['Test Anime Box Set 3 (DVD)', { title: 'Test Anime', type: 'tv' }],
    ['Test Anime: Collection 2 [Blu-ray]', { title: 'Test Anime', type: 'tv' }],
    ['Test Anime - Episodes 206-218 (DVD)', { title: 'Test Anime', type: 'tv' }],
    ['Test Hero 8-Film Set (Blu-ray)', { type: 'movie' }],
    ['Test Saga Box Set (DVD)', { title: 'Test Saga', type: 'movie' }],
    ['Test Film: The Subtitle', { title: 'Test Film: The Subtitle', type: null }],
    ['Fake Station 9 Pro Controller', { type: null }],
    ['Nintendo Switch Pro Controller', { title: 'Nintendo Switch Pro Controller', type: 'hardware', format: 'controller', platform: 'Nintendo Switch' }],
    ['Nintendo Switch Console with Neon Joy-Con', { type: 'hardware', format: 'console' }],
    ['Nintendo Switch Lite - Coral', { type: 'hardware', format: 'handheld' }],
    ['Xbox One Charging Dock', { type: 'hardware', format: 'accessory' }],
    ['Test Quest - Nintendo Switch', { title: 'Test Quest', type: 'game' }],
    ['Testo amiibo - Fake Bros. Series', { title: 'Testo', type: 'toys', format: 'figure', toyLine: 'amiibo', series: 'Fake Bros.' }],
    ['Fake Town amiibo Cards Series 1', { type: 'toys', format: 'nfc_card' }],
    ['Skylanders Fake Starter Pack - Xbox 360', { type: 'toys', format: 'starter_pack', toyLine: 'Skylanders' }],
    ['Fakemon TCG Fake Set Elite Trainer Box', { type: 'cards', format: 'sealed' }],
    ['Fake Hero Vol 2 TP', { title: 'Fake Hero Vol 2', format: 'trade_paperback', type: 'comic' }],
    ['Fake Hero Deluxe HC 25% Off', { title: 'Fake Hero Deluxe', format: 'hardcover', type: 'comic' }],
    ['Fake Saga Sc 2nd Printing', { title: 'Fake Saga', format: 'trade_paperback', markers: ['2nd Printing'] }],
  ];
  it.each(cases)('%s', (input, expected) => {
    expect(parseProductTitle(input)).toMatchObject(expected);
  });

  it('maps platforms to physical formats', () => {
    expect(gameFormatForPlatform('Nintendo Switch')).toBe('card');
    expect(gameFormatForPlatform('Super Nintendo')).toBe('cartridge');
    expect(gameFormatForPlatform('PlayStation 5')).toBe('disc');
  });
});

describe('titleSimilarity', () => {
  it('ignores case, punctuation and leading articles', () => {
    expect(titleSimilarity('The Matrix', 'matrix')).toBe(1);
    expect(titleSimilarity('Test Movie', 'Test Movie Returns')).toBeGreaterThan(0.6);
    expect(titleSimilarity('Test Movie', 'Completely Different')).toBeLessThan(0.3);
  });
});

describe('parseSourceLink', () => {
  it.each([
    ['https://musicbrainz.org/release/00000000-0000-4000-8000-000000000009', { provider: 'musicbrainz', id: '00000000-0000-4000-8000-000000000009' }],
    ['https://www.discogs.com/release/123456-Fake-Artist-Fake-Title', { provider: 'discogs', id: '123456' }],
    ['https://www.discogs.com/de/release/123456', { provider: 'discogs', id: '123456' }],
    ['https://www.themoviedb.org/tv/1396-fake-show', { provider: 'tmdb', id: 'tv/1396' }],
    ['themoviedb.org/movie/603', { provider: 'tmdb', id: 'movie/603' }],
    ['https://openlibrary.org/works/OL45804W/Fake_Title', { provider: 'openlibrary', id: 'OL45804W' }],
    ['https://www.blu-ray.com/movies/Fake-Movie-4K-Blu-ray/292578/', { provider: 'bluray_com', id: '292578/7' }],
    ['https://www.blu-ray.com/dvd/Fake-Show-The-Complete-First-Season-DVD/13783/#Review', { provider: 'bluray_com', id: '13783/21' }],
    ['https://books.google.com/books?id=abcDEF123&hl=en', { provider: 'googlebooks', id: 'abcDEF123' }],
    ['https://www.google.com/books/edition/Fake_Title/abcDEF123?hl=en', { provider: 'googlebooks', id: 'abcDEF123' }],
  ])('%s', (url, expected) => expect(parseSourceLink(url)).toEqual(expected));
  it('leaves titles and unknown links alone', () => {
    expect(parseSourceLink('The Matrix')).toBeNull();
    expect(parseSourceLink('https://www.discogs.com/master/123')).toBeNull();
    expect(parseSourceLink('https://example.com/release/1')).toBeNull();
  });
});
