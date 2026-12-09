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
  studio: string | null;
  releaseDate: string | null;
  discCount: number | null;
  upc: string | null;
  coverUrl: string | null;
  retailerExclusive: string | null;
  /** Present only if the lookup response includes it. */
  price: { amount: number; currency: string } | null;
  /** Whether the release is a TV season / series. */
  isTv: boolean;
}
