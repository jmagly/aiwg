// Shared live-runner numeric policy. Legacy preregistration projections retain their exact bytes.
export const LIVE_STOP_FRACTION = 0.8;
export const LIVE_ISSUE_CAP_USD = 2;
export const LIVE_RETRIES_PER_UNIT = 1;
export const LIVE_PRICE_FLOOR_PER_MILLION = 0.1;
export const LIVE_PER_REQUEST_TOKENS = 4000;
export const LIVE_FAILURE_TOLERANCE = {
  tv12MinimumMeasured: 12, egressPerClass: 1, dagFractionPerPattern: 0.05,
} as const;
