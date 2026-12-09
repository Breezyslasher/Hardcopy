/** Normalized Blu-ray.com release. The client maps raw app responses into this shape. */
export interface BlurayRelease {
  id: string;
  url: string | null;
  title: string;
  year: number | null;
  /** Hardcopy video format: 4k_uhd, bluray, bluray_3d, dvd... */
  format: string | null;
  editionName: string | null;
  steelbook: boolean;
  digibook: boolean;
  slipcover: boolean;
  /** Region code(s) as printed, e.g. "A", "B", "ABC", "1". */
  region: string | null;
  /** ISO country of this release, e.g. "US". */
  country: string | null;
  studio: string | null;
  releaseDate: string | null;
  discCount: number | null;
  upc: string | null;
  coverUrl: string | null;
  retailerExclusive: string | null;
  /** Whether the release is a TV season / series. */
  isTv: boolean;
}

/**
 * One entry in the `items` array of /api/querygtin.php, with the field names the
 * My Movies app reads. Only the fields Hardcopy maps are typed; everything the
 * app ignores is left out. All fields are optional: the API omits what does not
 * apply, and the mapper tolerates missing values.
 */
export interface BlurayItem {
  pid?: number;
  gpid?: number;
  ctid?: number;
  movieid?: number;
  title?: string;
  /** Leading article shown separately, e.g. "The". */
  the?: string;
  edition?: string;
  url?: string;
  coverurl0?: string;
  countrycode?: string;
  /** "YYYY" or "YYYY-YYYY" for a TV range. */
  year?: string;
  studio?: string;
  releasetimestamp?: number;
  numdiscs?: number;
  regions?: number;
  '3d'?: number;
  ultrahd?: number;
  tv?: number;
  tvseries?: number;
  slipcover?: number;
  slipbox?: number;
  retailerexclusiveid?: number;
  gtin?: string;
}

/** /api/products/get.php detail. A superset of BlurayItem with a few more fields. */
export interface BlurayProduct extends BlurayItem {
  gtin?: string;
  releasedate?: string;
  discs?: { num?: number; media?: string };
  packaging?: { slip?: number; slipbox?: number; revcover?: number; case?: string };
}
