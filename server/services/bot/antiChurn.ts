// Smart Dynamic Anti-Churn & Re-entry Guard state shared by the bot tick.
export const strikeDailyEntryCount: Record<string, number> = {};
export const PROFIT_POST_EXIT_COOLDOWN_MS = 2 * 60 * 1000; // 2-minute cooloff after a net profit exit to prevent immediate climax-tail chases across indices
export const GLOBAL_POST_EXIT_COOLDOWN_MS = 3 * 60 * 1000; // 3-minute global cooloff after any net-loss closed trade
export const QUICK_SL_WHIPSAW_COOLDOWN_MS = 10 * 60 * 1000; // 10-minute pause after an instant <=60s stop-loss whipsaw
export const CONSECUTIVE_LOSS_GLOBAL_COOLDOWN_MS = 15 * 60 * 1000; // 15-minute global pause after 2+ consecutive net losses across any indices
export const SAME_UNDERLYING_DIRECTION_COOLDOWN_MS = 12 * 60 * 1000; // 12-minute cooldown on same index + same CE/PE side to cut churn & brokerage drag
export const INDEX_LOSS_LOCKOUT_MS = 12 * 60 * 1000; // 12-minute cooldown on the ENTIRE underlying index after any loss on that index (prevents CE->PE whipsaws)
export const INDEX_CONSECUTIVE_LOSS_LOCKOUT_MS = 45 * 60 * 1000; // 45-minute lockout on an index if it has 2 consecutive losses today
export const STRIKE_LOCKOUT_MS = 45 * 60 * 1000; // 45-minute lockout on a strike after a winning exit (prevents post-peak give-back)
export const STRIKE_LOSS_LOCKOUT_MS = 60 * 60 * 1000; // 60-minute lockout on a strike after a net loss
export const MAX_STRIKE_ENTRIES_DEFAULT = 1; // Max 1 entry/day on a losing strike (no revenge trading)
export const MAX_STRIKE_ENTRIES_TRENDING = 1; // Max 1 entry/day per strike so exhausted winning strikes are never re-bought near tops
export const MAX_QUALITY_TRADES_PER_DAY = 5; // Quality-first daily cap to stop brokerage from erasing positive gross edge


