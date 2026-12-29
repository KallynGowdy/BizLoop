/** Marketing goals. The dashboard uses this too, so nothing here needs a Worker. */

/**
 * What can be measured. A `total` grows through the period, so it's compared with how much of
 * the period has passed. The others are the same whenever you look.
 */
export const METRICS = {
  conversions: { name: 'Conversions', aim: 'at least', total: true, unit: 'count' },
  clicks: { name: 'Clicks', aim: 'at least', total: true, unit: 'count' },
  spend: { name: 'Spend', aim: 'at most', total: true, unit: 'money' },
  cost_per_conversion: {
    name: 'Cost per conversion',
    aim: 'at most',
    total: false,
    unit: 'money',
  },
  return_on_ad_spend: {
    name: 'Return on ad spend',
    aim: 'at least',
    total: false,
    unit: 'times',
  },
} as const;
export type Metric = keyof typeof METRICS;

export type GoalStatus = 'not_started' | 'no_data' | 'on_track' | 'off_track' | 'met' | 'missed';

export interface Progress {
  /** The period this is about. For a monthly goal, it's this month. */
  from: string;
  to: string;
  campaign?: string;
  currency?: string;
  /** Up to now. It's null if there's nothing to divide by yet. */
  value?: number | null;
  status?: GoalStatus;
}

export interface Goal {
  id: string;
  description: string;
  metric: Metric | null;
  aim: 'at least' | 'at most' | null;
  /** Money is in the ad account's currency. A return of 4 is 4 back for each 1 spent. */
  target: number | null;
  customer_id: string | null;
  /** Empty means the whole ad account. */
  campaign_id: string | null;
  /** Both are empty if it's for each calendar month. */
  from: string | null;
  to: string | null;
  updated_at: string;
  updated_by: string;
  progress: Progress | { error: string } | null;
}
