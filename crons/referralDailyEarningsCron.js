// crons/referralDailyEarningsCron.js
import { yesterdayKeyIST } from "../utils/dateKey.js";
import { runReferralDailyEarningsForDate } from "../services/referralEarnings.service.js";

/**
 * Phase 4D — Cron entry
 * Runs once per day after attendance is finalized.
 * Default: process yesterday (IST).
 */
export default async function referralDailyEarningsCron() {
    const dateKey = yesterdayKeyIST();
    const out = await runReferralDailyEarningsForDate({ dateKey });
    console.log("[CRON] referralDailyEarningsCron:", out);
    return out;
}