// services/referralEarnings.service.js
import WorkerReferral from "../models/WorkerReferral.js";
import WorkerReferralDailyLedger from "../models/WorkerReferralDailyLedger.js";
import { countWorkingDays, getDailyEligibilitySignals } from "./referralAttendanceSafety.adapter.js";

/**
 * Phase 4D — Daily cron engine
 * - Activates referrals after 25 working days (B)
 * - Writes daily ledger rows
 * - Applies cap ₹595/day per referrer across all referrals
 */

function makeReason(code, text) {
    return { reasonCode: code, reasonText: text || "" };
}

export async function runReferralDailyEarningsForDate({ dateKey }) {
    // 1) Load referrals that can participate (including ones that might become ACTIVE today)
    const referrals = await WorkerReferral.find({
        status: { $in: ["INVITED", "ONBOARDED", "TRACKING", "ACTIVE"] },
        $or: [{ "flags.blocked": { $exists: false } }, { "flags.blocked": false }],
    }).lean();

    if (!referrals.length) return { ok: true, dateKey, processed: 0 };

    // 2) Ensure referral activation state based on B working days
    //    We only evaluate if referredWorkerId exists.
    for (const r of referrals) {
        if (!r?.referredWorkerId) continue;
        if (r.status === "ACTIVE") continue;

        const requiredDays = Number(r?.policy?.activationWorkingDays || 25);
        const workingDays = await countWorkingDays({ workerId: r.referredWorkerId, uptoDateKey: dateKey });

        const patch = {
            "stats.workingDaysCount": workingDays,
        };

        if (workingDays >= requiredDays) {
            patch.status = "ACTIVE";
            patch.activatedAt = r.activatedAt || new Date();
        } else {
            // Move into TRACKING once B exists (onboarded)
            if (r.status === "ONBOARDED" || r.status === "INVITED") patch.status = "TRACKING";
            if (!r.trackingStartedAt && (r.status === "ONBOARDED" || r.status === "INVITED")) patch.trackingStartedAt = new Date();
        }

        await WorkerReferral.updateOne({ _id: r._id }, { $set: patch });
    }

    // Re-fetch ACTIVE + linked referrals for earning calculation
    const activeRefs = await WorkerReferral.find({
        status: "ACTIVE",
        referredWorkerId: { $ne: null },
        $or: [{ "flags.blocked": { $exists: false } }, { "flags.blocked": false }],
    }).lean();

    // 3) Create ledger rows (baseAmount) for each ACTIVE referral for dateKey
    //    baseAmount = 35 if eligible, else 0.
    for (const r of activeRefs) {
        // Upsert protection (one per referral per date)
        const exists = await WorkerReferralDailyLedger.findOne({ referralId: r._id, dateKey }).lean();
        if (exists) continue;

        const rate = Number(r?.policy?.perDayRate || 35);

        // Signals for A and B
        const A = await getDailyEligibilitySignals({ workerId: r.referrerWorkerId, dateKey });
        const B = await getDailyEligibilitySignals({ workerId: r.referredWorkerId, dateKey });

        let eligible = true;
        let reason = makeReason("ELIGIBLE", "Eligible");

        if (!A?.present) {
            eligible = false;
            reason = makeReason("REFERRER_ABSENT", "Referrer absent");
        } else if (!B?.present) {
            eligible = false;
            reason = makeReason("REFERRED_ABSENT", "Referred worker absent");
        } else if (B?.safetyOk === false) {
            // ✅ Safety check ONLY for B
            eligible = false;
            reason = makeReason("REFERRED_SAFETY_FAIL", "Referred worker safety not eligible");
        }

        const baseAmount = eligible ? rate : 0;

        await WorkerReferralDailyLedger.create({
            referralId: r._id,
            referrerWorkerId: r.referrerWorkerId,
            referredWorkerId: r.referredWorkerId,
            dateKey,
            eligible,
            ...reason,
            baseRate: rate,
            baseAmount,
            capPerDay: Number(r?.policy?.capPerDay || 595),
            capApplied: false,
            finalAmount: 0, // filled after cap allocation step
            snapshot: {
                referrerOutcome: A?.outcome || "",
                referredOutcome: B?.outcome || "",

                // ✅ A safety is not required anymore
                referrerSafetyRequired: false,
                referrerSafetyCompliant: true,

                // ✅ B safety is required
                referredSafetyRequired: true,
                referredSafetyCompliant: B?.safetyOk !== false,
            },
        });
    }

    // 4) Apply cap per referrer for this dateKey
    //    - Sum baseAmount across referrals for each referrer
    //    - Allocate finalAmount sequentially until cap
    const rows = await WorkerReferralDailyLedger.find({ dateKey }).lean();
    const byReferrer = new Map();
    for (const row of rows) {
        const k = String(row.referrerWorkerId);
        if (!byReferrer.has(k)) byReferrer.set(k, []);
        byReferrer.get(k).push(row);
    }

    let cappedReferrers = 0;

    for (const [referrerId, list] of byReferrer.entries()) {
        // Only rows with baseAmount > 0 participate in cap allocation
        const cap = Number(list?.[0]?.capPerDay || 595);
        const eligibleRows = list.filter((x) => Number(x.baseAmount || 0) > 0);

        // If nothing eligible, set finalAmount=0 for all (best-effort)
        if (!eligibleRows.length) {
            await WorkerReferralDailyLedger.updateMany(
                { referrerWorkerId: referrerId, dateKey },
                { $set: { finalAmount: 0, capApplied: false } }
            );
            continue;
        }

        // Deterministic allocation: by createdAt ascending (or referralId)
        eligibleRows.sort((a, b) => {
            const ac = new Date(a.createdAt || 0).getTime();
            const bc = new Date(b.createdAt || 0).getTime();
            if (ac !== bc) return ac - bc;
            return String(a._id).localeCompare(String(b._id));
        });

        let remaining = cap;

        for (const row of list) {
            let finalAmount = 0;
            let capApplied = false;

            if (Number(row.baseAmount || 0) > 0) {
                finalAmount = Math.min(Number(row.baseAmount || 0), remaining);
                remaining -= finalAmount;
                capApplied = finalAmount < Number(row.baseAmount || 0);
            }

            await WorkerReferralDailyLedger.updateOne(
                { _id: row._id },
                { $set: { finalAmount, capApplied } }
            );
        }

        if (remaining < cap) cappedReferrers += 1;
    }

    // 5) Update referral lifetimeEarned (optional but useful for UI)
    //    We update for rows credited today.
    const credited = await WorkerReferralDailyLedger.find({ dateKey, finalAmount: { $gt: 0 } }).lean();
    for (const row of credited) {
        await WorkerReferral.updateOne(
            { _id: row.referralId },
            {
                $inc: { "stats.lifetimeEarned": Number(row.finalAmount || 0) },
                $set: { "stats.lastEarnedDateKey": dateKey },
            }
        );
    }

    return { ok: true, dateKey, processed: referrals.length, active: activeRefs.length, cappedReferrers };
}