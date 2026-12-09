import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Timestamps are ISO-8601 strings (UTC). Money is stored as integer minor units
// (cents) plus an ISO-4217 currency code. JSON columns hold validated objects.

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

const timestamps = {
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
};

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  ...timestamps,
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    // First characters of the token, shown in the UI so users can tell tokens apart.
    prefix: text('prefix').notNull(),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
  updatedAt: text('updated_at').notNull().default(now),
});

/** The work: the movie / album / book as a thing, independent of any release. */
export const works = sqliteTable(
  'works',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    creators: text('creators', { mode: 'json' }).$type<string[]>().notNull().default([]),
    coverUrl: text('cover_url'),
    externalIds: text('external_ids', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    ...timestamps,
  },
  (t) => [index('works_type_idx').on(t.type), index('works_title_idx').on(t.title)],
);

/** A specific release of a work (format, barcode, region, edition name...). */
export const editions = sqliteTable(
  'editions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    workId: integer('work_id')
      .notNull()
      .references(() => works.id, { onDelete: 'restrict' }),
    format: text('format').notNull(),
    barcode: text('barcode'),
    catalogNumber: text('catalog_number'),
    region: text('region'),
    publisher: text('publisher'),
    releaseDate: text('release_date'),
    editionName: text('edition_name'),
    discCount: integer('disc_count'),
    packagingNotes: text('packaging_notes'),
    coverUrl: text('cover_url'),
    externalIds: text('external_ids', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    // Media-type specific fields, validated per work type (see domain/media.ts).
    details: text('details', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    ...timestamps,
  },
  (t) => [
    index('editions_work_idx').on(t.workId),
    index('editions_barcode_idx').on(t.barcode),
  ],
);

/** A physical copy I own. */
export const copies = sqliteTable(
  'copies',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    editionId: integer('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'restrict' }),
    conditionMedia: text('condition_media'),
    conditionPackaging: text('condition_packaging'),
    completeness: text('completeness'),
    missingItems: text('missing_items', { mode: 'json' }).$type<string[]>().notNull().default([]),
    purchasePriceCents: integer('purchase_price_cents'),
    purchaseCurrency: text('purchase_currency'),
    purchaseDate: text('purchase_date'),
    purchaseLocation: text('purchase_location'),
    storageLocation: text('storage_location'),
    notes: text('notes'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
    ...timestamps,
  },
  (t) => [index('copies_edition_idx').on(t.editionId)],
);

/** Append-only value history for a copy or an edition. */
export const pricePoints = sqliteTable(
  'price_points',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    copyId: integer('copy_id').references(() => copies.id, { onDelete: 'cascade' }),
    editionId: integer('edition_id').references(() => editions.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    valueCents: integer('value_cents').notNull(),
    currency: text('currency').notNull(),
    conditionBasis: text('condition_basis'),
    recordedAt: text('recorded_at').notNull().default(now),
  },
  (t) => [
    index('price_points_copy_idx').on(t.copyId, t.recordedAt),
    index('price_points_edition_idx').on(t.editionId, t.recordedAt),
  ],
);

export const collections = sqliteTable('collections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  description: text('description'),
  ...timestamps,
});

export const collectionCopies = sqliteTable(
  'collection_copies',
  {
    collectionId: integer('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    copyId: integer('copy_id')
      .notNull()
      .references(() => copies.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.copyId] }),
    index('collection_copies_copy_idx').on(t.copyId),
  ],
);

export const wishlistItems = sqliteTable('wishlist_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  editionId: integer('edition_id').references(() => editions.id, { onDelete: 'cascade' }),
  workId: integer('work_id').references(() => works.id, { onDelete: 'cascade' }),
  targetPriceCents: integer('target_price_cents'),
  currency: text('currency'),
  notes: text('notes'),
  ...timestamps,
});

/**
 * Local barcode cache: step 0 of every barcode resolution. A barcode can map to
 * more than one edition (e.g. vinyl pressings sharing a UPC).
 */
export const barcodeMatches = sqliteTable(
  'barcode_matches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    barcode: text('barcode').notNull(),
    editionId: integer('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    confirmedByUser: integer('confirmed_by_user', { mode: 'boolean' }).notNull().default(false),
    source: text('source').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('barcode_matches_barcode_edition_uq').on(t.barcode, t.editionId)],
);

/** Cached responses from remote metadata providers, keyed by provider + request. */
export const providerCache = sqliteTable(
  'provider_cache',
  {
    key: text('key').primaryKey(),
    provider: text('provider').notNull(),
    value: text('value', { mode: 'json' }).notNull(),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('provider_cache_expires_idx').on(t.expiresAt)],
);
